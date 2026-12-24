import type { Browser } from "playwright-core";
import { AppError } from "../errors";

/*
 * HTML → PDF with headless Chromium. Chromium shapes Bangla conjuncts
 * (যুক্তাক্ষর) correctly with HarfBuzz and embeds the subset font, unlike
 * jsPDF/PDFKit. Rendering is sandboxed: JavaScript disabled, every network
 * request blocked (fonts are inlined as data URIs), one page per job.
 * Set CHROMIUM_PATH to use a system Chromium; otherwise Playwright's own.
 */

let browser: Promise<Browser> | null = null;
let active = 0;
/** Concurrent PDF jobs (each can use GBs of RAM for large reports). Default 1. */
const MAX_CONCURRENT = Math.max(1, Number(process.env.PDF_CONCURRENCY) || 1);
const waiters: (() => void)[] = [];

async function getBrowser(): Promise<Browser> {
  if (!browser) {
    const { chromium } = await import("playwright-core");
    browser = chromium
      .launch({
        executablePath: process.env.CHROMIUM_PATH || undefined,
        args: ["--no-sandbox", "--disable-dev-shm-usage", "--font-render-hinting=none"],
      })
      .then((b) => {
        b.on("disconnected", () => {
          browser = null;
        });
        return b;
      })
      .catch((e) => {
        browser = null;
        throw e;
      });
  }
  return browser;
}

async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENT) await new Promise<void>((r) => waiters.push(r));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    waiters.shift()?.();
  }
}

/** Rendering failed mid-job — usually Chromium was killed for lack of memory. */
const renderFailed = () =>
  new AppError("CONFLICT", "PDF তৈরি করা যায়নি — সম্ভবত সার্ভারে পর্যাপ্ত মেমরি নেই। কম মাস বাছাই করুন, অথবা “প্রিন্ট / PDF হিসেবে সেভ” বা Excel নিন।", {
    reason: "PDF_RENDER_FAILED",
  });

export async function htmlToPdf(html: string): Promise<Buffer> {
  return slot(async () => {
    let b: Browser;
    try {
      b = await getBrowser();
    } catch {
      throw new AppError("CONFLICT", "PDF তৈরির জন্য Chromium চালু করা যায়নি। সার্ভার কনফিগারেশন (CHROMIUM_PATH) পরীক্ষা করুন।");
    }
    let context: Awaited<ReturnType<Browser["newContext"]>>;
    try {
      context = await b.newContext({ javaScriptEnabled: false });
    } catch (e) {
      // The browser process died (e.g. killed for memory); relaunch on the next job.
      browser = null;
      console.error("PDF browser unavailable:", e);
      throw renderFailed();
    }
    try {
      await context.route("**/*", (route) => (route.request().url().startsWith("data:") ? route.continue() : route.abort()));
      const page = await context.newPage();
      await page.setContent(html, { waitUntil: "load", timeout: 30_000 });
      await page.emulateMedia({ media: "print" });
      const pdf = await page.pdf({
        format: "A4",
        landscape: html.includes("size: A4 landscape"),
        printBackground: true,
        preferCSSPageSize: true,
        displayHeaderFooter: true,
        headerTemplate: "<span></span>",
        footerTemplate:
          `<div style="width:100%;text-align:center;font-size:8px;color:#555;font-family:'Times New Roman','Liberation Serif',serif">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>`,
        margin: { top: "10mm", bottom: "12mm", left: "9mm", right: "9mm" },
      });
      return Buffer.from(pdf);
    } catch (e) {
      // The server keeps running; give the user a clear next step instead of a generic
      // 500. The original error stays in the server log.
      console.error("PDF rendering failed:", e);
      throw renderFailed();
    } finally {
      await context.close().catch(() => {});
    }
  });
}

export async function closePdfBrowser() {
  if (browser) {
    const b = await browser.catch(() => null);
    browser = null;
    await b?.close().catch(() => {});
  }
}

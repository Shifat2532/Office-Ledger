import { redirect } from "next/navigation";
import { getPageAuth } from "@/server/auth/page-auth";

export default async function Home() {
  redirect((await getPageAuth()) ? "/dashboard" : "/login");
}

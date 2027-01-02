import type { Metadata } from "next";
import { SearchAdminManager } from "@/features/search/search-admin-manager";

export const metadata: Metadata = {
  title: "语义检索",
};

export default function Page() {
  return <SearchAdminManager />;
}

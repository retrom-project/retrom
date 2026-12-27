"use client";
import { useMemo } from "react";
import { useSearchParams } from "next/navigation";
import { LibraryBrowser } from "@/features/library/library-browser";
import { readListFilters } from "@/features/library/use-library-query";

export default function Page() {
  const searchParams = useSearchParams();
  const initial = useMemo(() => readListFilters(searchParams), [searchParams]);
  return <LibraryBrowser kind="library" initial={initial} />;
}

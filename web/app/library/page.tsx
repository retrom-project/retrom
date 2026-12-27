"use client";
import { useMemo } from "react";
import { useSearchParams } from "next/navigation";
import { LibraryBrowser } from "@/features/library/library-browser";
import type { ListFilters } from "@/features/library/library-browser";

function readListFilters(params: URLSearchParams): ListFilters {
  const get = (key: string) => params.get(key) ?? undefined;
  return {
    q: get("q"),
    platformInstanceId: get("platformInstanceId"),
    platformId: get("platformId"),
    tagId: get("tagId"),
    folderId: get("folderId"),
    offset: get("offset"),
    sort: get("sort"),
    scanId: get("scanId"),
    all: get("all"),
  };
}

export default function Page() {
  const searchParams = useSearchParams();
  const initial = useMemo(() => readListFilters(searchParams), [searchParams]);
  return <LibraryBrowser kind="library" initial={initial} />;
}

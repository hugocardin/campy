"use client";

import {
  DEFAULT_SEARCH_VIEW_MODE,
  SEARCH_QUERY_VIEW,
  formatSearchViewModeParam,
  parseSearchViewMode,
  type SearchViewMode,
} from "@/lib/search-view-mode";
import { usePathname } from "@/i18n/navigation";
import { useSearchParams } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

type SearchViewContextValue = {
  viewMode: SearchViewMode;
  setViewMode: (mode: SearchViewMode) => void;
};

const SearchViewContext = createContext<SearchViewContextValue>({
  viewMode: DEFAULT_SEARCH_VIEW_MODE,
  setViewMode: () => {},
});

function readViewModeFromLocation(): SearchViewMode {
  return parseSearchViewMode(
    new URLSearchParams(window.location.search).get(SEARCH_QUERY_VIEW),
  );
}

function writeViewModeToUrl(mode: SearchViewMode) {
  const url = new URL(window.location.href);
  const param = formatSearchViewModeParam(mode);
  if (param) url.searchParams.set(SEARCH_QUERY_VIEW, param);
  else url.searchParams.delete(SEARCH_QUERY_VIEW);
  const next = `${url.pathname}${url.search}${url.hash}`;
  // Next.js skips its useSearchParams sync when replaceState is given the
  // current history state, because that state already carries `__NA`.
  // A null state lets Next copy its internals and publish the new query.
  window.history.replaceState(null, "", next);
}

export function SearchViewProvider({
  initialViewMode,
  children,
}: {
  initialViewMode: SearchViewMode;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const urlViewMode = parseSearchViewMode(searchParams.get(SEARCH_QUERY_VIEW));
  const [viewMode, setViewModeState] = useState(initialViewMode);
  const [prevUrlViewMode, setPrevUrlViewMode] = useState(urlViewMode);

  // Follow Next's query string. replaceState updates it without a server
  // render, and a later navigation back to `/` can reuse this provider with
  // the same initial Split prop.
  if (urlViewMode !== prevUrlViewMode) {
    setPrevUrlViewMode(urlViewMode);
    setViewModeState(urlViewMode);
  }

  useEffect(() => {
    const searchPath = window.location.pathname;
    const syncFromLocation = () => {
      queueMicrotask(() => {
        if (window.location.pathname !== searchPath) return;
        setViewModeState(readViewModeFromLocation());
      });
    };
    window.addEventListener("popstate", syncFromLocation);
    return () => window.removeEventListener("popstate", syncFromLocation);
  }, [pathname]);

  const setViewMode = useCallback((mode: SearchViewMode) => {
    const next = parseSearchViewMode(mode);
    setViewModeState(next);
    writeViewModeToUrl(next);
  }, []);

  const value = useMemo(
    () => ({ viewMode, setViewMode }),
    [viewMode, setViewMode],
  );

  return (
    <SearchViewContext.Provider value={value}>
      {children}
    </SearchViewContext.Provider>
  );
}

export function useSearchView(): SearchViewContextValue {
  return useContext(SearchViewContext);
}

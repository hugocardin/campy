"use client";

import {
  DEFAULT_SEARCH_VIEW_MODE,
  SEARCH_QUERY_VIEW,
  formatSearchViewModeParam,
  parseSearchViewMode,
  type SearchViewMode,
} from "@/lib/search-view-mode";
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
  if (typeof window === "undefined") return DEFAULT_SEARCH_VIEW_MODE;
  return parseSearchViewMode(
    new URLSearchParams(window.location.search).get(SEARCH_QUERY_VIEW),
  );
}

function writeViewModeToUrl(mode: SearchViewMode) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  const param = formatSearchViewModeParam(mode);
  if (param) url.searchParams.set(SEARCH_QUERY_VIEW, param);
  else url.searchParams.delete(SEARCH_QUERY_VIEW);
  const next = `${url.pathname}${url.search}${url.hash}`;
  window.history.replaceState(window.history.state ?? null, "", next);
}

export function SearchViewProvider({
  initialViewMode,
  children,
}: {
  initialViewMode: SearchViewMode;
  children: ReactNode;
}) {
  const searchParams = useSearchParams();
  const urlViewMode = parseSearchViewMode(searchParams.get(SEARCH_QUERY_VIEW));
  const [viewMode, setViewModeState] = useState(initialViewMode);
  const [prevUrlViewMode, setPrevUrlViewMode] = useState(urlViewMode);

  // Follow the live query string. replaceState updates the URL without a
  // server render, and a later navigation back to `/` can reuse this provider
  // with the same initial Split prop.
  if (urlViewMode !== prevUrlViewMode) {
    setPrevUrlViewMode(urlViewMode);
    setViewModeState(urlViewMode);
  }

  useEffect(() => {
    const sync = () => setViewModeState(readViewModeFromLocation());
    // Next client navigations use pushState, and view switches use
    // replaceState. Neither fires popstate, and useSearchParams does not
    // change when a replaceState URL is later replaced by a navigation
    // back to the same search string the hook already held.
    const pushState = window.history.pushState.bind(window.history);
    const replaceState = window.history.replaceState.bind(window.history);
    window.history.pushState = (...args) => {
      pushState(...args);
      sync();
    };
    window.history.replaceState = (...args) => {
      replaceState(...args);
      sync();
    };
    window.addEventListener("popstate", sync);
    return () => {
      window.history.pushState = pushState;
      window.history.replaceState = replaceState;
      window.removeEventListener("popstate", sync);
    };
  }, []);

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

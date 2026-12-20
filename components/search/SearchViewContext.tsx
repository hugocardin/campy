"use client";

import {
  DEFAULT_SEARCH_VIEW_MODE,
  SEARCH_QUERY_VIEW,
  formatSearchViewModeParam,
  parseSearchViewMode,
  type SearchViewMode,
} from "@/lib/search-view-mode";
import {
  createContext,
  useCallback,
  useContext,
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
  const [viewMode, setViewModeState] = useState(initialViewMode);
  const [prevInitial, setPrevInitial] = useState(initialViewMode);
  if (initialViewMode !== prevInitial) {
    setPrevInitial(initialViewMode);
    setViewModeState(initialViewMode);
  }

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

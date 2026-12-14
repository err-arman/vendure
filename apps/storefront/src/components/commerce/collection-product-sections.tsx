"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FragmentOf, ResultOf, readFragment } from "@/graphql";
import { ProductCard } from "@/components/commerce/product-card";
import { CollectionTabs, type CollectionTab } from "@/components/commerce/collection-tabs";
import { StickyCartBar } from "@/components/commerce/sticky-cart-bar";
import { StickySearchBar } from "@/components/commerce/sticky-search-bar";
import { SearchInput } from "@/components/commerce/search-input";
import { SearchProductsQuery } from "@/lib/vendure/queries";
import { ProductCardFragment } from "@/lib/vendure/fragments";
import { useTranslations } from "next-intl";
import { usePathname, useRouter } from "@/i18n/navigation";
import { Image as ImageIcon, Search } from "lucide-react";
import { Price } from "@/components/commerce/price";
import type { SearchSuggestion } from "@/components/commerce/search-controls";
import { ALL_ROASTS, RoastFilter } from "@/components/commerce/roast-filter";
import type { PreOrderInfo } from "@/lib/preorder";
import { getProductCardId } from "@/lib/vendure/product-card";

const SUGGESTION_ENDPOINT = "/api/search";
const SUGGESTION_LIMIT = 6;

type SearchItem = ResultOf<typeof SearchProductsQuery>["search"]["items"][number];
type ProductCardData = FragmentOf<typeof ProductCardFragment>;

function getProductName(item: SearchItem): string {
  return readFragment(ProductCardFragment, item as ProductCardData).productName;
}

function getFacetValueIds(item: SearchItem): readonly string[] {
  return readFragment(ProductCardFragment, item as ProductCardData).facetValueIds;
}

interface Section {
  id: string;
  name: string;
  items: SearchItem[];
}

export interface RoastFacet {
  name: string;
  values: Array<{ id: string; name: string }>;
}

interface CollectionProductSectionsProps {
  sections: Section[];
  pageSize: number;
  roastFacet?: RoastFacet;
  preOrderByProductId?: Record<string, PreOrderInfo>;
}

function ProductSection({
  id,
  name,
  items,
  pageSize,
  scrollOffset,
  preOrderByProductId,
}: Section & {
  pageSize: number;
  scrollOffset: number;
  preOrderByProductId?: Record<string, PreOrderInfo>;
}) {
  const t = useTranslations("Product");
  const [visibleCount, setVisibleCount] = useState(pageSize);
  const sentinelRef = useRef<HTMLDivElement>(null);

  // A new filter result must start its progressive reveal from the top.
  useEffect(() => {
    setVisibleCount(pageSize);
  }, [items, pageSize]);

  const hasMore = visibleCount < items.length;
  const visibleItems = items.slice(0, visibleCount);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !hasMore) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          setVisibleCount((n) => Math.min(n + pageSize, items.length));
        }
      },
      { rootMargin: "200px" },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, pageSize, items.length]);

  return (
    <section id={id} className="pt-10" style={{ scrollMarginTop: scrollOffset }}>
      <h2 className="mb-4 text-xl font-semibold tracking-tight text-foreground">
        {name}
      </h2>

      {visibleItems.length === 0 ? (
        <div className="py-12 text-center text-muted-foreground">
          {t("noProductsFound")}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-2 xl:grid-cols-3">
            {visibleItems.map((product, i) => (
              <ProductCard
                key={`${id}-product-${i}`}
                product={product}
                collectionSlug={id}
                preOrder={preOrderByProductId?.[getProductCardId(product)]}
              />
            ))}
          </div>
          {hasMore && (
            <div ref={sentinelRef} className="flex justify-center py-8">
              <span className="animate-pulse text-sm text-muted-foreground">
                {t("loading")}
              </span>
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function CollectionProductSections({
  sections,
  pageSize,
  roastFacet,
  preOrderByProductId,
}: CollectionProductSectionsProps) {
  const t = useTranslations("Product");
  const [query, setQuery] = useState("");
  const [selectedRoast, setSelectedRoast] = useState<string>(ALL_ROASTS);
  const [activeId, setActiveId] = useState(() => sections[0]?.id ?? "");

  // Drop a selection whose facet value disappeared from the catalog.
  useEffect(() => {
    if (
      selectedRoast !== ALL_ROASTS &&
      !roastFacet?.values.some((value) => value.id === selectedRoast)
    ) {
      setSelectedRoast(ALL_ROASTS);
    }
  }, [roastFacet, selectedRoast]);

  const router = useRouter();
  const pathname = usePathname();
  const [suggestions, setSuggestions] = useState<SearchSuggestion[]>([]);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(-1);
  const searchContainerRef = useRef<HTMLDivElement>(null);
  const fetchRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Fetch product suggestions (debounced) from the backend as the user types.
  useEffect(() => {
    const term = query.trim();
    setHighlightIndex(-1);

    if (fetchRef.current) clearTimeout(fetchRef.current);

    if (term.length < 2) {
      setSuggestions([]);
      setSuggestionsLoading(false);
      setSuggestionsOpen(false);
      return;
    }

    setSuggestionsLoading(true);
    fetchRef.current = setTimeout(async () => {
      try {
        const res = await fetch(
          `${SUGGESTION_ENDPOINT}?term=${encodeURIComponent(term)}&limit=${SUGGESTION_LIMIT}`,
        );
        const data = (await res.json()) as { items?: SearchSuggestion[] };
        setSuggestions(data.items ?? []);
      } catch {
        setSuggestions([]);
      } finally {
        setSuggestionsLoading(false);
      }
      setSuggestionsOpen(true);
    }, 250);

    return () => {
      if (fetchRef.current) clearTimeout(fetchRef.current);
    };
  }, [query]);

  useEffect(() => {
    return () => {
      if (fetchRef.current) clearTimeout(fetchRef.current);
    };
  }, []);

  // Close the suggestion dropdown when clicking outside.
  useEffect(() => {
    if (!suggestionsOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(e.target as Node)
      ) {
        setSuggestionsOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [suggestionsOpen]);

  const navigateToSearch = useCallback(
    (term: string) => {
      const params = new URLSearchParams();
      if (term) params.set("query", term);
      router.push(`${pathname}?${params.toString()}`, {
        scroll: false,
      });
    },
    [pathname, router],
  );

  const navigateToProduct = useCallback(
    (slug: string) => {
      setSuggestionsOpen(false);
      router.push(`/product/${slug}`);
    },
    [router],
  );

  const handleSubmit = useCallback(() => {
    const term = query.trim();
    if (!term) return;
    setSuggestionsOpen(false);
    navigateToSearch(term);
  }, [query, navigateToSearch]);

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!suggestionsOpen || suggestions.length === 0) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightIndex((i) => (i + 1) % suggestions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightIndex((i) => (i <= 0 ? suggestions.length - 1 : i - 1));
    } else if (e.key === "Enter" && highlightIndex >= 0) {
      e.preventDefault();
      navigateToProduct(suggestions[highlightIndex].slug);
    } else if (e.key === "Escape") {
      setSuggestionsOpen(false);
    }
  };

  const showPopover =
    suggestionsOpen && query.trim().length >= 2 && !suggestionsLoading;

  const normalizedQuery = query.trim().toLowerCase();

  const filteredSections = useMemo(
    () =>
      sections
        .map((section) => ({
          ...section,
          items: section.items.filter((item) => {
            if (
              normalizedQuery &&
              !getProductName(item).toLowerCase().includes(normalizedQuery)
            ) {
              return false;
            }
            if (selectedRoast === ALL_ROASTS) return true;
            return getFacetValueIds(item).includes(selectedRoast);
          }),
        }))
        .filter((section) => section.items.length > 0),
    [sections, normalizedQuery, selectedRoast],
  );

  const collections = useMemo<CollectionTab[]>(
    () =>
      filteredSections.map((section) => ({
        id: section.id,
        name: section.name,
      })),
    [filteredSections],
  );

  // Scrollspy suppression: while a tab-triggered smooth scroll is in progress
  // the active tab should stay on the clicked collection until the scroll
  // actually settles, so intermediate sections never steal the selection.
  const spyRef = useRef(false);

  // Keep the selection aligned with the visible sections: default to the first
  // collection and never leave activeId pointing at a tab that doesn't exist.
  useEffect(() => {
    if (filteredSections.length === 0) return;
    setActiveId((current) =>
      filteredSections.some((s) => s.id === current)
        ? current
        : filteredSections[0].id,
    );
  }, [filteredSections]);

  // Deterministically compute which section covers the scroll-spy trigger
  // line from the current scroll position. Unlike IntersectionObserver entry
  // timing, this always resolves to a valid section, so the active tab's
  // underline can never go blank.
  const getActiveSectionId = useCallback(() => {
    const spyLine = window.innerHeight * 0.35;
    let current = filteredSections[0]?.id ?? "";
    for (const section of filteredSections) {
      const el = document.getElementById(section.id);
      if (el && el.getBoundingClientRect().top <= spyLine) {
        current = section.id;
      }
    }
    return current;
  }, [filteredSections]);

  // Highlight the section currently in view while the user scrolls.
  useEffect(() => {
    const handleScroll = () => {
      if (spyRef.current) return;
      setActiveId(getActiveSectionId());
    };
    handleScroll();
    window.addEventListener("scroll", handleScroll, { passive: true });
    window.addEventListener("resize", handleScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", handleScroll);
      window.removeEventListener("resize", handleScroll);
    };
  }, [getActiveSectionId]);

  const scrollToSection = useCallback(
    (id: string) => {
      setActiveId(id);

      const target = document.getElementById(id);
      if (!target) return;

      // Suppress the scrollspy until the smooth scroll settles on its target,
      // then recompute from the final scroll position. Suppression ends only
      // when scrolling actually stops, so it can't expire mid-scroll and let
      // an intermediate section hijack the freshly-selected tab.
      spyRef.current = true;
      target.scrollIntoView({ behavior: "smooth", block: "start" });

      let lastY = window.scrollY;
      let settled = 0;
      const started = performance.now();
      const finish = () => {
        const y = window.scrollY;
        if (Math.abs(y - lastY) < 1) settled += 1;
        else settled = 0;
        lastY = y;

        if (settled >= 3 || performance.now() - started > 4000) {
          spyRef.current = false;
          setActiveId(getActiveSectionId());
          return;
        }
        requestAnimationFrame(finish);
      };
      requestAnimationFrame(finish);
    },
    [getActiveSectionId],
  );

  const sentinelRef = useRef<HTMLDivElement>(null);
  const [tabsStuck, setTabsStuck] = useState(false);

  // The sticky bar grows when the tabs wrap onto more rows, so anchor section
  // scrolling to the measured height of the search/tabs column (excluding the
  // suggestion popover) instead of a fixed scroll margin.
  const stickyContentRef = useRef<HTMLDivElement>(null);
  const [stickyOffset, setStickyOffset] = useState(144);

  useEffect(() => {
    const bar = stickyContentRef.current;
    if (!bar) return;

    // 8px vertical padding on both sides of the bar, plus 8px breathing room.
    const update = () => setStickyOffset(bar.getBoundingClientRect().height + 24);
    update();

    const observer = new ResizeObserver(update);
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel) return;
    const observer = new IntersectionObserver(
      ([entry]) => setTabsStuck(!entry.isIntersecting),
      { threshold: 0 },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <div ref={sentinelRef} className="h-px w-full" aria-hidden />
      <StickySearchBar
        containerRef={searchContainerRef}
        contentRef={stickyContentRef}
        content={
          <>
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <SearchInput
                  query={query}
                  onQueryChange={setQuery}
                  onSubmit={handleSubmit}
                  searchInputProps={{
                    onKeyDown: handleSearchKeyDown,
                    onFocus: () => {
                      if (query.trim().length >= 2) setSuggestionsOpen(true);
                    },
                  }}
                />
              </div>
              {roastFacet && roastFacet.values.length > 0 && (
                <RoastFilter
                  options={roastFacet.values}
                  value={selectedRoast}
                  onChange={(value) => {
                    setSelectedRoast(value);
                    setSuggestionsOpen(false);
                  }}
                />
              )}
            </div>
            {collections.length > 0 && (
              <CollectionTabs
                collections={collections}
                activeId={activeId}
                onSelect={(id) => {
                  setSuggestionsOpen(false);
                  scrollToSection(id);
                }}
              />
            )}
          </>
        }
        popover={
          showPopover && (
          <div className="mx-auto w-full max-w-7xl rounded-2xl border border-border bg-popover/95 p-1.5 shadow-xl shadow-stone-900/[0.08] backdrop-blur-xl">
            <button
              type="button"
              onClick={() => navigateToSearch(query.trim())}
              className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-muted"
            >
              <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span>
                {t("searchFor")}{" "}
                <span className="font-medium text-foreground">
                  {query.trim()}
                </span>
              </span>
            </button>

            {suggestions.length === 0 ? (
              <p className="px-3 py-2 text-sm text-muted-foreground">
                {t("noSearchResultsShort")}
              </p>
            ) : (
              <ul className="mt-0.5">
                {suggestions.map((item, index) => (
                  <li key={item.productId}>
                    <button
                      type="button"
                      onPointerDown={() => navigateToProduct(item.slug)}
                      onMouseEnter={() => setHighlightIndex(index)}
                      className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors ${
                        highlightIndex === index ? "bg-muted" : ""
                      }`}
                    >
                      {item.productAsset?.preview ? (
                        <img
                          src={item.productAsset.preview}
                          alt={item.productName}
                          className="h-10 w-10 shrink-0 rounded-lg object-cover"
                        />
                      ) : (
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                          <ImageIcon className="h-5 w-5" />
                        </span>
                      )}
                      <span className="flex flex-1 flex-col">
                        <span className="line-clamp-1 text-sm font-medium text-foreground">
                          {item.productName}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {item.priceWithTax?.__typename === "SinglePrice" ? (
                            <Price
                              value={item.priceWithTax.value ?? 0}
                              currencyCode={item.currencyCode ?? undefined}
                            />
                          ) : item.priceWithTax?.__typename === "PriceRange" ? (
                            <Price
                              value={item.priceWithTax.min ?? 0}
                              currencyCode={item.currencyCode ?? undefined}
                            />
                          ) : null}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
    />

      <div className={tabsStuck ? "pb-20" : ""}>
        {filteredSections.length === 0 ? (
          <p className="py-16 text-center text-muted-foreground">
            {t("noProductsFound")}
          </p>
        ) : (
          filteredSections.map((section) => (
            <ProductSection
              key={section.id}
              id={section.id}
              name={section.name}
              items={section.items}
              pageSize={pageSize}
              scrollOffset={stickyOffset}
              preOrderByProductId={preOrderByProductId}
            />
          ))
        )}
      </div>

      <StickyCartBar show={tabsStuck} />
    </>
  );
}

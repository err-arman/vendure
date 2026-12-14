"use client";

import Image from "next/image";
import { FragmentOf, readFragment } from "@/graphql";
import { ProductCardFragment } from "@/lib/vendure/fragments";
import { Price } from "@/components/commerce/price";
import { Link } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { ProductCardAction } from "@/components/commerce/product-card-action";
import { WhatsAppButton } from "@/components/commerce/whatsapp-button";
import type { PreOrderInfo } from "@/lib/preorder";

interface ProductCardProps {
  product: FragmentOf<typeof ProductCardFragment> | null | undefined;
  collectionSlug?: string;
  preOrder?: PreOrderInfo | null;
}

export function ProductCard({
  product: productProp,
  collectionSlug,
  preOrder,
}: ProductCardProps) {
  const t = useTranslations("Product");
  const product = productProp
    ? readFragment(ProductCardFragment, productProp)
    : null;

  if (!product) {
    return null;
  }

  const priceWithTax = product.priceWithTax;

  const productHref = collectionSlug
    ? `/product/${product.slug}?collection=${collectionSlug}`
    : `/product/${product.slug}`;

  const currentPrice =
    priceWithTax?.__typename === "PriceRange"
      ? (priceWithTax.min ?? 0)
      : priceWithTax?.__typename === "SinglePrice"
        ? (priceWithTax.value ?? 0)
        : 0;

  // Variants with different prices make this a range, so the card has to say
  // "From" — otherwise the lowest price looks like the only price.
  const hasPriceRange =
    priceWithTax?.__typename === "PriceRange" &&
    priceWithTax.min !== priceWithTax.max;

  const descriptionText = product.description?.replace(/<[^>]*>/g, "").trim();

  // A pre-order product may legitimately have no saleable stock. Only show the
  // regular "out of stock" label once it is no longer in a pre-order phase.
  const showOutOfStock =
    !product.inStock &&
    (!preOrder?.isPreOrder || preOrder.phase === "released");

  const preOrderBadge =
    preOrder?.phase === "coming-soon"
      ? t("comingSoon")
      : preOrder?.phase === "open"
        ? t("preOrder")
        : null;

  // Show the release date on pre-order listings until the product is released.
  // The label is pre-formatted on the server to avoid timezone differences
  // between the server render and hydration.
  const releaseDateLabel =
    preOrder?.isPreOrder && preOrder.phase !== "released"
      ? preOrder.releaseDateLabel
      : null;

  const desktopPriceLabel =
    priceWithTax?.__typename === "PriceRange" ? (
      hasPriceRange ? (
        <>
          <span className="mr-1.5 text-sm font-semibold text-white">
            {t("from")}
          </span>

          <Price
            value={priceWithTax.min ?? 0}
            currencyCode={product.currencyCode}
          />
        </>
      ) : (
        <Price
          value={priceWithTax.min ?? 0}
          currencyCode={product.currencyCode}
        />
      )
    ) : priceWithTax?.__typename === "SinglePrice" ? (
      <Price
        value={priceWithTax.value ?? 0}
        currencyCode={product.currencyCode}
      />
    ) : null;

  return (
    <div className="relative w-full">
      {/* =========================================================
          DESKTOP + TABLET
          ========================================================= */}
      <div className="hidden md:block">
        <div className="relative w-full">
          <Link href={productHref} className="block w-full">
            <div className="overflow-hidden rounded-xl bg-[#f1f5f9]">
              {/* Product name */}
              <div className="px-20 pb-1 pt-2">
                <p className="text-center text-sm font-bold uppercase tracking-wide text-[#111827]">
                  {product.productName}
                </p>
                {showOutOfStock && (
                  <p className="mt-1 text-center text-[11px] font-semibold uppercase tracking-wide text-red-600">
                    {t("outOfStock")}
                  </p>
                )}
                {releaseDateLabel && (
                  <p className="mt-1 text-center text-[11px] font-medium text-[#555B46]">
                    {t("releasesOn", { date: releaseDateLabel })}
                  </p>
                )}
              </div>

              {/* Image */}
              <div className="relative aspect-square overflow-hidden">
                {preOrderBadge && (
                  <span className="absolute left-3 top-3 z-20 rounded-full bg-primary px-3 py-1 text-[10px] font-bold uppercase tracking-wide text-primary-foreground shadow-sm">
                    {preOrderBadge}
                  </span>
                )}
                {product.productAsset ? (
                  <Image
                    src={product.productAsset.preview}
                    alt={product.productName}
                    fill
                    sizes="(max-width: 1024px) 33vw, 400px"
                    className="object-contain p-8 transition-transform duration-500"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-sm text-muted-foreground">
                    {t("noImage")}
                  </div>
                )}

                {/* Desktop price badge */}
                <div className="absolute bottom-4 right-4">
                  <div className="relative inline-flex min-h-[34px] items-center rounded-r-lg bg-[#555B46] px-4 py-2 text-sm font-bold text-white">
                    {desktopPriceLabel}

                    <div
                      className="absolute left-[-14px] top-0 h-0 w-0"
                      style={{
                        borderTop: "17px solid transparent",
                        borderBottom: "17px solid transparent",
                        borderRight: "14px solid #555B46",
                      }}
                    />

                    <span className="absolute left-[-4px] top-1/2 z-20 h-2 w-2 -translate-y-1/2 rounded-full bg-[#999]" />
                  </div>
                </div>
              </div>
            </div>
          </Link>

          {/* Desktop WhatsApp ask button */}
          <WhatsAppButton
            productSlug={product.slug}
            compact
            label={t("whatsappAskIn")}
            className="absolute right-3 top-1 z-30 h-10 w-10 rounded-full border-0 bg-[#D9E4DD] p-0 shadow-none hover:bg-[#C0C8B6] dark:bg-white/15 dark:hover:bg-white/25"
          />

          {/* Desktop cart button */}
          <ProductCardAction
            productId={product.productId}
            productSlug={product.slug}
            currencyCode={product.currencyCode}
            inStock={product.inStock}
            preOrder={preOrder}
            className={(inCart, outOfStock) =>
              `absolute right-11 top-12 z-30 flex h-8 w-11 items-center justify-center rounded-lg shadow-sm transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-[#A3B18A] focus:ring-offset-2 ${
                outOfStock
                  ? "bg-transparent text-black shadow-none"
                  : inCart
                    ? "bg-[#A3B18A] text-black"
                    : "bg-[#D9E4DD] text-black hover:bg-[#C0C8B6]"
              }`
            }
            iconClassName="h-4 w-4"
          />
        </div>
      </div>

      {/* =========================================================
    MOBILE
    ========================================================= */}
      <div className="block md:hidden">
        <div className="flex w-full rounded-2xl border border-[#e5e7eb] bg-white p-3">
          {/* Left content */}
          <div className="flex min-w-0 flex-1 flex-col pr-3">
            <Link href={productHref} className="flex min-w-0 flex-col">
              {/* Product name */}
              <h3 className="text-[14px] font-semibold leading-[20px] text-[#111827]">
                {product.productName}
              </h3>

              {releaseDateLabel && (
                <p className="mt-0.5 text-[10px] font-semibold text-[#555B46]">
                  {t("releasesOn", { date: releaseDateLabel })}
                </p>
              )}

              {/* Price */}
              <div className="mt-1">
                <span className="text-[13px] font-bold text-primary">
                  {hasPriceRange && (
                    <span className="mr-1 text-sm font-semibold text-primary">
                      {t("from")}
                    </span>
                  )}
                  <Price
                    value={currentPrice}
                    currencyCode={product.currencyCode}
                  />
                </span>
              </div>
            </Link>

            {/* Description with WhatsApp anchored to the end of the second line */}
            <div className="relative mt-2 min-h-11 min-w-0">
              {descriptionText ? (
                <Link href={productHref} className="block">
                  <p className="min-w-0 line-clamp-2 overflow-hidden text-sm leading-[18px] text-[#6b7280]">
                    {descriptionText}
                  </p>
                </Link>
              ) : null}
              {/* <div className="pointer-events-none absolute right-0 bottom-0 flex h-7 items-center bg-gradient-to-l from-white via-white to-transparent pl-3">
                <WhatsAppButton
                  productSlug={product.slug}
                  compact
                  label={t("whatsappAskIn")}
                  className="pointer-events-auto h-7 shrink-0 gap-1 rounded-full border-0 bg-[#f3f4f6] px-2 text-[11px] font-semibold text-black shadow-none hover:bg-[#e5e7eb] dark:bg-muted dark:text-foreground dark:hover:bg-muted/80"
                />
              </div> */}
            </div>

            {/* Bottom row */}
            <div className="mt-auto flex items-center pt-2">
              {showOutOfStock && (
                <span className="text-[10px] font-semibold uppercase tracking-wide text-red-600">
                  {t("outOfStock")}
                </span>
              )}
            </div>
          </div>

          {/* Right image */}
          <div className="relative w-[110px] shrink-0 self-stretch">
            <Link href={productHref} className="block">
              <div className="relative aspect-square overflow-hidden rounded-xl bg-[#f3f4f6]">
                {preOrderBadge && (
                  <span className="absolute left-1.5 top-1.5 z-10 rounded-full bg-primary px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-primary-foreground shadow-sm">
                    {preOrderBadge}
                  </span>
                )}
                {product.productAsset ? (
                  <Image
                    src={product.productAsset.preview}
                    alt={product.productName}
                    fill
                    sizes="110px"
                    className="object-contain"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-[10px] text-muted-foreground">
                    {t("noImage")}
                  </div>
                )}
              </div>
            </Link>
            {/* Action buttons — half over the image bottom edge */}
            <div className="absolute inset-x-0 bottom-1.5 z-10 flex translate-y-1/2 items-center justify-between">
              <WhatsAppButton
                productSlug={product.slug}
                iconOnly
                className="h-9 w-9 shrink-0 rounded-full border-0 bg-[#f3f4f6] p-0 text-black shadow-md hover:bg-[#e5e7eb] dark:bg-muted dark:text-foreground dark:hover:bg-muted/80"
              />
              <ProductCardAction
                productId={product.productId}
                productSlug={product.slug}
                currencyCode={product.currencyCode}
                inStock={product.inStock}
                preOrder={preOrder}
                className={(inCart, outOfStock) =>
                  `flex h-9 w-9 items-center justify-center rounded-full shadow-md transition-all ${
                    outOfStock
                      ? "bg-white text-[#9ca3af]"
                      : inCart
                        ? "bg-[#A3B18A] text-black"
                        : "bg-white text-[#111827]"
                  }`
                }
                iconClassName="h-5 w-5"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

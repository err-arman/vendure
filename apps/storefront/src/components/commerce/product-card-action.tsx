"use client";

import { useState, type ReactNode } from "react";
import { Check, ShoppingCart } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCart } from "@/components/providers/cart-provider";
import { VariantPickerDialog } from "@/components/commerce/variant-picker-dialog";
import type { PreOrderInfo } from "@/lib/preorder";

interface ProductCardActionProps {
  productId: string;
  productSlug: string;
  currencyCode?: string | null;
  inStock?: boolean;
  preOrder?: PreOrderInfo | null;
  className: (inCart: boolean, outOfStock?: boolean) => string;
  iconClassName?: string;
  children?: ReactNode;
}

export function ProductCardAction({
  productId,
  productSlug,
  currencyCode,
  inStock = true,
  preOrder,
  className,
  iconClassName,
  children,
}: ProductCardActionProps) {
  const t = useTranslations("Product");
  const { isInCart } = useCart();
  const [addedNow, setAddedNow] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const inCart = addedNow || isInCart(productId);
  const isComingSoon = preOrder?.phase === "coming-soon";
  const isPreOrderEnded = preOrder?.phase === "ended";
  // A pre-order product may have no saleable stock yet; the picker handles the
  // actual pre-order gating, so only block the button when purchasing is off.
  const outOfStock =
    !inStock && !preOrder?.canPreOrder && !isComingSoon && !isPreOrderEnded;

  return (
    <>
      <button
        type="button"
        onClick={() => setPickerOpen(true)}
        disabled={outOfStock || isComingSoon || isPreOrderEnded}
        aria-label={
          isComingSoon
            ? t("comingSoon")
            : isPreOrderEnded
              ? t("preOrderEnded")
              : outOfStock
                ? t("outOfStock")
                : preOrder?.canPreOrder
                  ? t("preOrderNow")
                  : inCart
                    ? t("inCart")
                    : t("addToCart")
        }
        className={className(inCart, outOfStock)}
      >
        {inCart ? (
          <Check className={iconClassName} />
        ) : (
          <ShoppingCart className={iconClassName} />
        )}
        {children}
      </button>
      <VariantPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        productSlug={productSlug}
        currencyCode={currencyCode ?? undefined}
        preOrder={preOrder}
        onAdded={() => {
          setAddedNow(true);
          window.setTimeout(() => setAddedNow(false), 2000);
        }}
      />
    </>
  );
}
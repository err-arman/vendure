"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { CreditCard } from "lucide-react";
import { useCheckout } from "../checkout-provider";
import { useTranslations } from "next-intl";

interface PaymentStepProps {
  onComplete: () => void;
}

// Inline SVGs because this HTML goes through dangerouslySetInnerHTML —
// lucide-react components can't be rendered inside a raw HTML string.
const COPY_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`;
const CHECK_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;

function renderDescription(description: string, code: string, copied: boolean) {
  if (!description.includes("{{code}}")) return description;

  const codeBlock = `<span class="inline-flex items-center gap-1 align-middle not-prose">
    <span class="font-mono font-semibold text-primary">${code}</span>
    <button type="button" class="copy-code-btn inline-flex items-center justify-center h-5 w-5 rounded hover:bg-muted" data-copy-value="${code}" aria-label="Copy code">
      ${copied ? CHECK_ICON_SVG : COPY_ICON_SVG}
    </button>
  </span>`;

  return description.replaceAll("{{code}}", codeBlock);
}

export default function PaymentStep({ onComplete }: PaymentStepProps) {
  const t = useTranslations("Checkout");
  const {
    paymentMethods,
    selectedPaymentMethodCode,
    setSelectedPaymentMethodCode,
    order,
  } = useCheckout();

  const [copiedValue, setCopiedValue] = useState<string | null>(null);
  const [mfsMobileNumber, setMfsMobileNumber] = useState("");

  const paymentReference = order?.code
    ? order.code.slice(0, 5).toUpperCase()
    : "";
  const isMfsSelected = selectedPaymentMethodCode === "mfs";

  const handleDescriptionClick = async (
    e: React.MouseEvent<HTMLDivElement>,
  ) => {
    const btn = (e.target as HTMLElement).closest(
      ".copy-code-btn",
    ) as HTMLElement | null;
    if (!btn) return;
    const value = btn.getAttribute("data-copy-value");
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedValue(value);
      setTimeout(() => setCopiedValue(null), 2000);
    } catch {
      // clipboard API needs a secure context (https or localhost)
    }
  };

  const handleContinue = () => {
    if (!selectedPaymentMethodCode) return;
    if (isMfsSelected && !mfsMobileNumber) return;
    onComplete();
  };

  if (paymentMethods.length === 0) {
    return (
      <div className="text-center py-8">
        <p className="text-muted-foreground">{t("noPaymentMethods")}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <h3 className="font-semibold">{t("selectPaymentMethod")}</h3>

      <RadioGroup
        value={selectedPaymentMethodCode || ""}
        onValueChange={setSelectedPaymentMethodCode}
      >
        {paymentMethods.map((method) => (
          <Label
            key={method.code}
            htmlFor={method.code}
            className="cursor-pointer"
          >
            <Card className="p-4">
              <div className="flex items-center gap-3">
                <RadioGroupItem value={method.code} id={method.code} />
                <CreditCard className="h-5 w-5 text-muted-foreground" />
                <div className="flex-1">
                  <p className="font-medium">{method.name}</p>
                  {method.description && (
                    <div
                      className="text-sm text-muted-foreground mt-1 [&_p]:mt-0"
                      onClick={handleDescriptionClick}
                      dangerouslySetInnerHTML={{
                        __html: renderDescription(
                          method.description,
                          paymentReference,
                          copiedValue === paymentReference,
                        ),
                      }}
                    />
                  )}
                </div>
              </div>
            </Card>
          </Label>
        ))}
      </RadioGroup>

      {isMfsSelected && (
        <Card className="p-4 space-y-1">
          <Label htmlFor="mfs-mobile">
            Your mobile number (the one you're paying from)
          </Label>
          <Input
            id="mfs-mobile"
            type="tel"
            inputMode="numeric"
            placeholder="01XXXXXXXXX"
            value={mfsMobileNumber}
            onChange={(e) => setMfsMobileNumber(e.target.value)}
          />
        </Card>
      )}

      <Button
        onClick={handleContinue}
        disabled={
          !selectedPaymentMethodCode || (isMfsSelected && !mfsMobileNumber)
        }
        className="w-full"
      >
        {t("continueToReview")}
      </Button>
    </div>
  );
}

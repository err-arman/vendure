"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import { Card } from "@/components/ui/card";
import { Loader2, MapPin } from "lucide-react";
import { useRouter } from "@/i18n/navigation";
import { useCheckout } from "../checkout-provider";
import { setDeliveryArea as setDeliveryAreaAction } from "../actions";
import { useTranslations, useLocale } from "next-intl";
import { toIntlLocale } from "@/i18n/locale-utils";

interface DeliveryStepProps {
  onComplete: () => void;
}

export default function DeliveryStep({ onComplete }: DeliveryStepProps) {
  const t = useTranslations("Checkout");
  const locale = useLocale();
  const intlLocale = toIntlLocale(locale);
  const router = useRouter();
  const { deliveryAreas, order } = useCheckout();
  const [selectedAreaId, setSelectedAreaId] = useState<string | null>(
    () => {
      if (order.deliveryArea?.deliveryAreaId) {
        const stillAvailable = deliveryAreas.some(
          area => area.id === order.deliveryArea?.deliveryAreaId,
        );
        if (stillAvailable) {
          return order.deliveryArea.deliveryAreaId;
        }
      }
      return deliveryAreas.length === 1 ? deliveryAreas[0].id : null;
    },
  );
  const [submitting, setSubmitting] = useState(false);

  const handleContinue = async () => {
    if (!selectedAreaId) return;

    setSubmitting(true);
    try {
      await setDeliveryAreaAction(selectedAreaId);
      router.refresh();
      onComplete();
    } catch (error) {
      console.error("Error setting shipping method:", error);
    } finally {
      setSubmitting(false);
    }
  };

  if (deliveryAreas.length === 0) {
    return (
      <div className="text-center py-8">
        <p className="text-muted-foreground">{t("noDeliveryAreas")}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <h3 className="font-semibold">{t("selectDeliveryArea")}</h3>

      <RadioGroup
        value={selectedAreaId || ""}
        onValueChange={setSelectedAreaId}
      >
        {deliveryAreas.map((area) => (
          <Label key={area.id} htmlFor={area.id} className="cursor-pointer">
            <Card className="p-4">
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-3 flex-1">
                  <RadioGroupItem value={area.id} id={area.id} />
                  <MapPin className="h-5 w-5 text-muted-foreground" />
                  <div>
                    <p className="font-medium">{area.name}</p>
                    {area.description && (
                      <p className="text-sm text-muted-foreground mt-1">
                        {area.description}
                      </p>
                    )}
                  </div>
                </div>
                <div className="text-right flex-shrink-0">
                  <p className="font-semibold">
                    {area.priceWithTax === 0
                      ? t("free")
                      : (area.priceWithTax / 100).toLocaleString(intlLocale, {
                          style: "currency",
                          currency: order.currencyCode,
                        })}
                  </p>
                </div>
              </div>
            </Card>
          </Label>
        ))}
      </RadioGroup>

      <Button
        onClick={handleContinue}
        disabled={!selectedAreaId || submitting}
        className="w-full"
      >
        {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        {t("continueToPayment")}
      </Button>
    </div>
  );
}

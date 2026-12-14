"use client";

import { createContext, useContext, ReactNode, useState } from "react";
import { CheckoutOrder } from "./types";

interface CustomerAddress {
  id: string;
  fullName?: string | null;
  company?: string | null;
  streetLine1: string;
  streetLine2?: string | null;
  city?: string | null;
  province?: string | null;
  postalCode?: string | null;
  country: { id: string; code: string; name: string };
  phoneNumber?: string | null;
  defaultShippingAddress?: boolean | null;
  defaultBillingAddress?: boolean | null;
}

interface Country {
  id: string;
  code: string;
  name: string;
}

interface DeliveryAreaQuote {
  id: string;
  name: string;
  description?: string | null;
  price: number;
  priceWithTax: number;
}

interface PaymentMethod {
  id: string;
  name: string;
  code: string;
  description?: string | null;
  isEligible: boolean;
  eligibilityMessage?: string | null;
}

interface CheckoutContextType {
  order: CheckoutOrder;
  addresses: CustomerAddress[];
  countries: Country[];
  deliveryAreas: DeliveryAreaQuote[];
  paymentMethods: PaymentMethod[];
  selectedPaymentMethodCode: string | null;
  setSelectedPaymentMethodCode: (code: string | null) => void;
  mfsMobileNumber: string;
  setMfsMobileNumber: (value: string) => void;
  isGuest: boolean;
}

const CheckoutContext = createContext<CheckoutContextType | null>(null);

interface CheckoutProviderProps {
  children: ReactNode;
  order: CheckoutOrder;
  addresses: CustomerAddress[];
  countries: Country[];
  deliveryAreas: DeliveryAreaQuote[];
  paymentMethods: PaymentMethod[];
  isGuest: boolean;
}

export function CheckoutProvider({
  children,
  order,
  addresses,
  countries,
  deliveryAreas,
  paymentMethods,
  isGuest,
}: CheckoutProviderProps) {
  const [selectedPaymentMethodCode, setSelectedPaymentMethodCode] = useState<
    string | null
  >(paymentMethods.length === 1 ? paymentMethods[0].code : null);
  const [mfsMobileNumber, setMfsMobileNumber] = useState("");

  return (
    <CheckoutContext.Provider
      value={{
        order,
        addresses,
        countries,
        deliveryAreas,
        paymentMethods,
        selectedPaymentMethodCode,
        setSelectedPaymentMethodCode,
        mfsMobileNumber,
        setMfsMobileNumber,
        isGuest,
      }}
    >
      {children}
    </CheckoutContext.Provider>
  );
}

export function useCheckout() {
  const context = useContext(CheckoutContext);
  if (!context) {
    throw new Error("useCheckout must be used within CheckoutProvider");
  }
  return context;
}

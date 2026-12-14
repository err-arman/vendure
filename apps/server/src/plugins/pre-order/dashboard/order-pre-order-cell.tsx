import { Badge } from '@vendure/dashboard';

/**
 * Cell renderer for the order list `preOrder` custom field. The value is
 * `null` for orders placed before this snapshot was introduced.
 */
export function OrderPreOrderCell({ value }: { value?: boolean | null }) {
  if (value === true) {
    return <Badge>Pre-order</Badge>;
  }
  if (value === false) {
    return <span className="text-sm text-muted-foreground">Normal</span>;
  }
  return (
    <span
      className="cursor-help text-sm text-muted-foreground"
      title="This order was placed before pre-order tracking was enabled."
    >
      —
    </span>
  );
}

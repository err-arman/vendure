import { Badge } from '@vendure/dashboard';

/**
 * Side-panel block for the order detail page. Shows whether the order was
 * placed as a pre-order and the earliest release date of its pre-order items.
 */
export function OrderPreOrderBlock({ context }: { context: any }) {
  const customFields = context.entity?.customFields;
  if (!customFields) {
    return null;
  }

  const isPreOrder = customFields.preOrder;
  const releaseDate = customFields.preOrderReleaseDate;

  return (
    <div className="space-y-1 text-sm">
      {isPreOrder === true ? (
        <>
          <Badge>Pre-order</Badge>
          {releaseDate && (
            <p>
              Release date:{' '}
              {new Date(releaseDate).toLocaleDateString(undefined, {
                year: 'numeric',
                month: 'short',
                day: 'numeric',
              })}
            </p>
          )}
        </>
      ) : isPreOrder === false ? (
        <p className="font-medium">Normal order</p>
      ) : (
        <p
          className="cursor-help text-muted-foreground"
          title="This order was placed before pre-order tracking was enabled."
        >
          Not tracked
        </p>
      )}
    </div>
  );
}

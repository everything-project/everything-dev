import { CaretLeftIcon, CaretRightIcon } from "@phosphor-icons/react";
import { Button } from "@/ui";

export function CursorPagination({
  total,
  rangeStart,
  rangeEnd,
  hasPrevious,
  hasNext,
  onPrevious,
  onNext,
  testId,
}: {
  total: number;
  rangeStart: number;
  rangeEnd: number;
  hasPrevious: boolean;
  hasNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  testId: string;
}) {
  return (
    <div className="flex items-center justify-end gap-2" data-testid={testId}>
      <span className="text-sm text-muted-foreground tabular-nums">
        {total === 0 ? "0" : `${rangeStart}–${rangeEnd}`} of {total}
      </span>
      <Button
        variant="outline"
        size="sm"
        disabled={!hasPrevious}
        onClick={onPrevious}
        data-testid={`${testId}.prev`}
      >
        <CaretLeftIcon />
        Previous
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={!hasNext}
        onClick={onNext}
        data-testid={`${testId}.next`}
      >
        Next
        <CaretRightIcon />
      </Button>
    </div>
  );
}

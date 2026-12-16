import {
  CaretDownIcon,
  CaretLeftIcon,
  CaretRightIcon,
  CaretUpDownIcon,
  CaretUpIcon,
} from "@phosphor-icons/react";
import {
  type ColumnDef,
  createColumnHelper,
  createSortedRowModel,
  type Header,
  type ReactTable,
  type RowData,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_datetime,
  sortFn_text,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { cn } from "cn";
import type { ReactNode } from "react";
import { Button, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/ui";

export const dataTableFeatures = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: {
    alphanumeric: sortFn_alphanumeric,
    text: sortFn_text,
    datetime: sortFn_datetime,
  },
});

export type DataTableFeatures = typeof dataTableFeatures;

export type DataTableColumnDef<TData extends RowData> = ColumnDef<DataTableFeatures, TData, any>;

export function createDataTableColumnHelper<TData extends RowData>() {
  return createColumnHelper<DataTableFeatures, TData>();
}

export interface DataTableProps<TData extends RowData> {
  columns: DataTableColumnDef<TData>[];
  data: TData[];
  getRowId: (row: TData) => string;
  testId: string;
  empty?: ReactNode;
}

export function DataTable<TData extends RowData>({
  columns,
  data,
  getRowId,
  testId,
  empty,
}: DataTableProps<TData>) {
  const table = useTable({
    features: dataTableFeatures,
    columns,
    data,
    getRowId,
  });

  const rows = table.getRowModel().rows;

  return (
    <div className="overflow-x-auto rounded-2xl border border-border" data-testid={testId}>
      <Table>
        <TableHeader>
          {table.getHeaderGroups().map((group) => (
            <TableRow key={group.id}>
              {group.headers.map((header) => (
                <TableHead key={header.id}>
                  {header.isPlaceholder ? null : <SortableHeader table={table} header={header} />}
                </TableHead>
              ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={columns.length} className="h-24 text-center">
                <div className="text-muted-foreground">{empty ?? "No results."}</div>
              </TableCell>
            </TableRow>
          ) : (
            rows.map((row) => (
              <TableRow key={row.id} data-testid={`${testId}.row-${row.id}`}>
                {row.getAllCells().map((cell) => (
                  <TableCell key={cell.id}>
                    <table.FlexRender cell={cell} />
                  </TableCell>
                ))}
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </div>
  );
}

function SortableHeader<TData extends RowData>({
  table,
  header,
}: {
  table: ReactTable<DataTableFeatures, TData>;
  header: Header<DataTableFeatures, TData>;
}) {
  const content = <table.FlexRender header={header} />;
  if (!header.column.getCanSort()) return content;
  const sorted = header.column.getIsSorted();
  const Icon = sorted === "asc" ? CaretUpIcon : sorted === "desc" ? CaretDownIcon : CaretUpDownIcon;
  return (
    <Button
      variant="ghost"
      size="sm"
      className="-ml-3"
      onClick={header.column.getToggleSortingHandler()}
      data-testid={`sort-${header.column.id}`}
    >
      {content}
      <Icon className={cn("size-3.5", !sorted && "text-muted-foreground")} />
    </Button>
  );
}

/**
 * Cursor pagination over the registry contract's `meta.nextCursor` — pages
 * are addressed by the server's opaque cursors, so "previous" walks a local
 * stack of visited cursors instead of an offset.
 */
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

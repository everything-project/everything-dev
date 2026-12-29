import { cn } from "cn";
import type { ComponentProps } from "react";

export function ViewportAside({ className, ...props }: ComponentProps<"aside">) {
  return (
    <aside
      className={cn(
        "flex flex-col gap-6 lg:sticky lg:top-24 lg:max-h-[calc(100dvh-7rem)] lg:overflow-y-auto lg:pr-1",
        className,
      )}
      {...props}
    />
  );
}

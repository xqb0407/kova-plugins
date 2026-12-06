import * as React from "react";
import { cn } from "@/lib/utils";

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "flex h-9 w-full min-w-0 rounded-control border border-input bg-card px-3 py-2 text-[13px] shadow-none outline-none transition-[color,border-color] duration-150",
        "placeholder:text-muted-foreground/55 focus-visible:border-ink focus-visible:ring-0",
        "disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export { Input };

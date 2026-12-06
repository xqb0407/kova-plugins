import * as React from "react";
import { cn } from "@/lib/utils";

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex min-h-24 w-full resize-none rounded-control border border-input bg-card px-3 py-2 text-[13px] leading-relaxed shadow-none outline-none transition-[color,border-color] duration-150",
        "placeholder:text-muted-foreground/55 focus-visible:border-ink focus-visible:ring-0",
        "disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };

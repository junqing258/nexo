import * as React from "react";
import * as TabsPrimitive from "@radix-ui/react-tabs";
import { cn } from "@/lib/utils";

export const Tabs = TabsPrimitive.Root;

const TabsVariantContext = React.createContext<"pill" | "underline">("pill");

export interface TabsListProps extends React.ComponentPropsWithoutRef<typeof TabsPrimitive.List> {
  variant?: "pill" | "underline";
}

export function TabsList({ className, variant = "pill", ...props }: TabsListProps) {
  return (
    <TabsVariantContext.Provider value={variant}>
      <TabsPrimitive.List
        className={cn(
          variant === "underline"
            ? "inline-flex w-full items-center gap-1 border-b border-hairline bg-transparent"
            : "inline-flex items-center gap-2 bg-transparent",
          className
        )}
        {...props}
      />
    </TabsVariantContext.Provider>
  );
}

export function TabsTrigger({
  className,
  ...props
}: React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>) {
  const variant = React.useContext(TabsVariantContext);
  return (
    <TabsPrimitive.Trigger
      className={cn(
        variant === "underline"
          ? "inline-flex items-center justify-center whitespace-nowrap border-b-[1.5px] border-transparent px-2.5 py-2.5 text-xs font-medium leading-none text-steel transition-colors duration-150 cursor-pointer hover:text-ink data-[state=active]:border-ink data-[state=active]:text-ink"
          : "inline-flex items-center justify-center whitespace-nowrap rounded-full bg-soft-cloud px-4 py-2 text-xs font-medium leading-none text-ink transition-colors duration-150 cursor-pointer hover:bg-hairline/80 dark:hover:bg-accent data-[state=active]:bg-primary data-[state=active]:text-primary-foreground",
        className
      )}
      {...props}
    />
  );
}

export function TabsContent({
  className,
  ...props
}: React.ComponentPropsWithoutRef<typeof TabsPrimitive.Content>) {
  return <TabsPrimitive.Content className={cn("mt-4 focus-visible:outline-none", className)} {...props} />;
}

"use client";

import React from "react";
import { Info } from "lucide-react";

import { EmptyState, ScreenHeader } from "@/components/internal/shared/screen_kit";
import { MainScreenWrapper } from "@/components/internal/shared/screen_wrappers";

/** What this screen can't do yet, said once and plainly. */
export function NotAvailable({ children }) {
  return (
    <p className="flex items-start gap-2 rounded-lg border border-border bg-surface-subtle px-3 py-2.5 text-sm text-text-secondary">
      <Info className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/** A screen whose whole job isn't built yet: what it will be for, and what works today. */
export function UnavailableScreen({ title, description, icon, heading, children, action }) {
  return (
    <MainScreenWrapper>
      <ScreenHeader title={title} description={description} />
      <div className="rounded-xl border border-border bg-surface-subtle">
        <EmptyState icon={icon} title={heading} description={children} action={action} />
      </div>
    </MainScreenWrapper>
  );
}

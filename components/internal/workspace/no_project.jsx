"use client";

import React, { useEffect, useState } from "react";
import { FolderOpen, RotateCcw } from "lucide-react";
import { LoadingScreen } from "@geiger/ui";
import { Button } from "@geiger/ui/button";

import { EmptyState } from "@/components/internal/shared/screen_kit";
import { useProject } from "@/context/project-context";
import { getUser } from "@/lib/supabase/user";
import { goToSuiteLogin, suiteHref } from "@/lib/workspace/suite_session";

/** Shown when no project could be opened: signed-out people go to login, everyone else is told the next step. */
export function NoProject() {
  const { failed, refresh } = useProject();
  const [signedIn, setSignedIn] = useState(false);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    let alive = true;
    getUser().then((user) => {
      if (!alive) return;
      if (user) setSignedIn(true);
      else goToSuiteLogin();
    });
    return () => {
      alive = false;
    };
  }, []);

  if (!signedIn) return <LoadingScreen size={80} />;

  const retry = async () => {
    setRetrying(true);
    await refresh();
    setRetrying(false);
  };

  return (
    <div className="flex h-full min-h-[60vh] w-full items-center justify-center p-6">
      <div className="w-full max-w-md rounded-xl border border-border bg-surface-subtle">
        {failed ? (
          <EmptyState
            icon={RotateCcw}
            title="Your projects didn't load"
            description="Check your connection and try again."
            action={
              <Button onClick={retry} disabled={retrying}>
                Try again
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={FolderOpen}
            title="You need a project first"
            description="Files in Assets live inside a project. Create one on your organisation page, or ask a teammate to add you to theirs, then come back here."
            action={
              <Button asChild className="bg-primary text-primary-foreground hover:bg-primary/90">
                <a href={suiteHref("/org")}>Open your organisation</a>
              </Button>
            }
          />
        )}
      </div>
    </div>
  );
}

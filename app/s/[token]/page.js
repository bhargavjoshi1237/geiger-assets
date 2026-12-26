import { GalleryPasswordForm } from "@/components/internal/screens/projects/galleries/public/gallery_password_form";
import {
  SharedLinkUnavailable,
  SharedLinkView,
} from "@/components/internal/screens/projects/collaboration/shared_link_view";
import { loadShared, openShare } from "@/lib/supabase/share_server";

export const dynamic = "force-dynamic";

/**
 * Public recipient page for a shared link.
 *
 * Access is resolved here, on the server: a missing, revoked or expired link
 * shows one "not available" page, and a protected one shows only the password
 * form until the unlock route has set its cookie.
 */
export default async function SharedLinkPage({ params }) {
  const { token } = await params;
  const opened = await openShare(token);
  if (!opened) return <SharedLinkUnavailable />;
  if (opened.problem) return <GalleryPasswordForm path={`/s/${encodeURIComponent(token)}`} name="Shared with you" noun="link" />;

  const { link } = opened;
  const { title, assets } = await loadShared(link);
  return (
    <SharedLinkView
      token={link.token}
      title={title}
      isCollection={link.subjectType === "collection"}
      allowDownload={link.allowDownload}
      expiresAt={link.expiresAt}
      assets={assets}
    />
  );
}

export async function generateMetadata({ params }) {
  const { token } = await params;
  const opened = await openShare(token);
  return {
    title: "Shared with you - Geiger Assets",
    description: "View assets shared from a Geiger Assets workspace.",
    robots: opened?.link.isPublic ? undefined : { index: false, follow: false },
  };
}

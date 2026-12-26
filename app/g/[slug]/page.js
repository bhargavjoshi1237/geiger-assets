import { notFound } from "next/navigation";

import { GalleryView } from "@/components/internal/screens/projects/galleries/public/gallery_view";
import { GalleryPasswordForm } from "@/components/internal/screens/projects/galleries/public/gallery_password_form";
import {
  accessProblem,
  loadGalleryAssets,
  loadGalleryBySlug,
  loadGalleryCover,
  openGallery,
} from "@/lib/supabase/gallery_server";
import { loadGalleryStore } from "@/lib/commerce/server";

/**
 * Public page for a published gallery.
 *
 * Access is resolved here, on the server, before any content is rendered: a
 * private, unpublished or expired gallery 404s, and a password-protected one
 * renders only the gate until the unlock route has set its cookie. The password
 * itself is never sent to the browser.
 */
export default async function GalleryPage({ params }) {
  const { slug } = await params;
  const opened = await openGallery(slug);
  if (!opened) notFound();
  const { gallery, problem } = opened;

  if (problem === "password") {
    return <GalleryPasswordForm path={`/g/${encodeURIComponent(slug)}`} name={gallery.name} />;
  }
  // Private, unpublished and expired galleries are indistinguishable from a
  // missing one, so a guessed slug reveals nothing about what exists.
  if (problem) notFound();

  const [items, store] = await Promise.all([loadGalleryAssets(gallery), loadGalleryStore(gallery)]);
  const cover = await loadGalleryCover(gallery, items);
  return <GalleryView gallery={gallery} items={items} cover={cover} store={store} />;
}

export async function generateMetadata({ params }) {
  const { slug } = await params;
  const resolved = await loadGalleryBySlug(slug);
  const gallery = resolved?.gallery;
  const problem = accessProblem(gallery);
  if (problem && problem !== "password") return { title: "Gallery not found" };

  const indexable = gallery.visibility === "public" && gallery.status === "published";
  // Share previews fall back to the cover, but only for a gallery a visitor
  // could actually open — a gated one mustn't leak its contents in the card.
  const cover =
    !gallery.seo?.ogImage && !problem
      ? await loadGalleryCover(gallery)
      : null;
  const ogImage = gallery.seo?.ogImage || cover?.thumbnailUrl || null;
  return {
    title: gallery.seo?.title || gallery.name || "Gallery",
    description: gallery.seo?.description || gallery.headline || undefined,
    // Unlisted and private galleries stay out of search results regardless of
    // what the SEO tab says.
    robots: indexable ? undefined : { index: false, follow: false },
    openGraph: {
      title: gallery.seo?.title || gallery.name,
      description: gallery.seo?.description || gallery.headline || undefined,
      images: ogImage ? [ogImage] : undefined,
    },
    twitter: { card: ogImage ? "summary_large_image" : "summary" },
  };
}

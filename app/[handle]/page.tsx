import { PublicProfileWebMcp } from "@/components/public-profile-webmcp";
import { projectVisiblePublicProfile } from "@/src/domain/visible-public-profile";
import { ProfileName, ProfileLinks } from "@/components/profile-identity";
import { RetainedMailboxAggregate } from "@/components/retained-mailbox-aggregate";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { ProductCard } from "@/components/product-card";
import { getPublicMailboxAggregate } from "@/src/data/get-public-mailbox-aggregate";
import { getListedToolSlugs } from "@/src/data/search";
import { listedToolSlug } from "@/src/domain/search-listing";
import { getPublicProfile } from "@/src/data/get-public-profile";
import { publicPageMetadata } from "@/src/server/public-site";
import { reportHref } from "@/src/domain/report-link";
import styles from "./profile.module.css";

type ProfilePageProps = {
  params: Promise<{ handle: string }>;
};

export async function generateMetadata({
  params,
}: ProfilePageProps): Promise<Metadata> {
  const { handle } = await params;
  try {
    const profile = await getPublicProfile(handle);
    if (!profile) return { title: "Page not found", robots: { index: false, follow: false } };
    return publicPageMetadata(profile.displayName, profile.bio, profile.handle);
  } catch {
    return { title: "Tooling page", robots: { index: false, follow: false } };
  }
}

export default async function ProfilePage({ params }: ProfilePageProps) {
  const { handle: rawHandle } = await params;

  // An invalid handle or an unpublished profile is absent (404). A malformed
  // payload or an unavailable backend throws to ./error.tsx instead.
  const profile = await getPublicProfile(rawHandle);

  if (!profile) notFound();
  if (profile.handle !== rawHandle) permanentRedirect(`/${profile.handle}`);
  const [retainedSources, toolPages] = await Promise.all([getPublicMailboxAggregate(profile.handle), getListedToolSlugs(profile.handle)]);
  // The request's day, so a snapshot's and a price's age read the same in the server's HTML and the visitor's browser.
  const today = new Date().toISOString().slice(0, 10);

  // No app/[handle]/loading.tsx and no in-page Suspense here: either one
  // around this await would stream HTTP 200 before notFound() can set 404.
  return (
    <main>
      <PublicProfileWebMcp profile={projectVisiblePublicProfile(profile)} />
      <div className="profile-context"><p>@{profile.handle} / TOOLING PAGE</p></div>

      <section className="stack" aria-labelledby="stack-heading">
        <div className="section-heading">
          <div>
            <h1 id="stack-heading" className={styles.name}><ProfileName profile={profile} /></h1>
            {profile.bio && <p className={styles.bio}>{profile.bio}</p>}
            <ProfileLinks profile={profile} />
          </div>
          <p>{profile.cards.length.toString().padStart(2, "0")} PRODUCTS</p>
        </div>

        {profile.cards.length === 0 ? (
          <div className="empty-state">
            <h3>No published products yet.</h3>
            <p>Draft and private records stay off this page.</p>
          </div>
        ) : (
          <div className="card-grid">
            {profile.cards.map((card, index) => (
              <ProductCard
                key={`${card.product.slug}-${index}`}
                card={card}
                index={index}
                goTo={card.goTo}
                profileHandle={profile.handle}
                today={today}
                toolPageLink={toolPages.has(listedToolSlug(card.product) ?? "")}
              />
            ))}
          </div>
        )}
      </section>

      <RetainedMailboxAggregate sources={retainedSources} />

      <footer className="profile-footer">
        <div>
          <span>@{profile.handle}</span>
        </div>
        <a href={reportHref(`Report proper-respect.com/${profile.handle}`)}>
          Report this page
        </a>
        <Link href="/app/collection">Open your private collection →</Link>
      </footer>
    </main>
  );
}

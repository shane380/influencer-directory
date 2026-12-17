import type { Metadata } from "next";

// Public page shared with creators by link — its preview must read as a
// request from the brand, not as the internal dashboard, and it must stay
// out of search engines.
export const metadata: Metadata = {
  title: "Nama — ads for your approval",
  description: "Take a look at the ads we'd like to run and let us know what you think.",
  robots: { index: false, follow: false },
  openGraph: {
    title: "Nama — ads for your approval",
    description: "Take a look at the ads we'd like to run and let us know what you think.",
    siteName: "Nama",
  },
};

export default function AdReviewLayout({ children }: { children: React.ReactNode }) {
  return children;
}

import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { AppNav } from "@/components/app-nav";
import { AuthProvider } from "@/components/auth-provider";
import { DeviceSetup } from "@/components/device-setup";
import { AppTour } from "@/components/app-tour";
import { DraftSender } from "@/components/local-drafts";
import { PocketKeeper } from "@/components/pocket-keeper";
import { NameCheck } from "@/components/name-check";
import { OfflineGate } from "@/components/offline-gate";
import { TestingBanner } from "@/components/testing-banner";
import { KeepOnLeave, OfflineSupport } from "@/components/offline-support";
import { FaviconSync } from "@/components/favicon-sync";
import { LaunchSplash } from "@/components/launch-splash";
import { ThemeSwitcher } from "@/components/theme-switcher";
import { DESCRIPTION, shareMetadata } from "@/lib/share-metadata";
import { themeScript } from "@/lib/theme";
import "./globals.css";

/**
 * Moves a page opened over plain http (a link typed or shared without "https://") to https before
 * anything loads: the browser only gives a secure page what sign-in, offline copies and
 * notifications need (crypto.subtle, crypto.randomUUID, service workers).
 */
const httpsScript = `if(location.protocol==="http:"&&!/^(localhost|127\\.0\\.0\\.1|\\[::1\\])$/.test(location.hostname))location.replace("https:"+location.href.slice(5))`;

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Rocket",
  description: DESCRIPTION,
  ...shareMetadata("Rocket"),
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#070a10" },
    { media: "(prefers-color-scheme: light)", color: "#eceef2" },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      // The theme script sets data-theme before React loads.
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: httpsScript }} />
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="flex min-h-full flex-col">
        <TestingBanner />
        <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 px-2 py-6 sm:gap-6 sm:px-4 sm:py-16">
          <AuthProvider>
            <FaviconSync />
            <LaunchSplash />
            <AppNav />
            <OfflineSupport />
            <NameCheck />
            <KeepOnLeave />
            <DraftSender />
            <PocketKeeper />
            <DeviceSetup />
            <AppTour />
            <OfflineGate>{children}</OfflineGate>
          </AuthProvider>
        </main>
        <footer className="flex flex-col items-center gap-3 px-4 pb-8">
          <ThemeSwitcher />
          <span className="font-mono text-xs text-muted">
            Rocket v{process.env.NEXT_PUBLIC_APP_VERSION}
            {process.env.NEXT_PUBLIC_BUILD_NUMBER &&
              ` · build ${process.env.NEXT_PUBLIC_BUILD_NUMBER} (${process.env.NEXT_PUBLIC_COMMIT})`}
          </span>
        </footer>
      </body>
    </html>
  );
}

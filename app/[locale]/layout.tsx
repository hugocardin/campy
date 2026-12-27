import { routing } from "@/i18n/routing";
import { configuredSiteOrigin } from "@/lib/public-origin";
import { cn } from "@/lib/utils";
import { NextIntlClientProvider } from "next-intl";
import { ThemeProvider } from "next-themes";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import "@fontsource/geist-mono";
import "@fontsource/geist-mono/500.css";
import "@fontsource/geist-sans";
import "@fontsource/geist-sans/500.css";
import "@fontsource/geist-sans/600.css";
import "@fontsource/geist-sans/700.css";

import { DisplayCurrencyProvider } from "@/components/currency/DisplayCurrencyProvider";
import GuestMainChrome from "@/components/layout/GuestMainChrome";
import Header from "@/components/layout/header";
import MainScrollReset from "@/components/layout/MainScrollReset";
import { loadDisplayCurrencyState } from "@/lib/display-currency";
import { getMessages } from "next-intl/server";
import { Toaster } from "sonner";
import "./globals.css";

const siteOrigin = configuredSiteOrigin();

export const metadata: Metadata = siteOrigin
  ? { metadataBase: new URL(siteOrigin) }
  : {};

export default async function LocaleLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;

  // Validate locale (prevents invalid /abc/ routes)
  if (!routing.locales.includes(locale as never)) {
    notFound();
  }

  const messages = await getMessages();
  const displayCurrency = await loadDisplayCurrencyState();
  // Pass a timezone-stable year so the client footer hydrates with the same value.
  const copyrightYear = new Date().getUTCFullYear();

  return (
    <html
      lang={locale}
      suppressHydrationWarning
      className={cn(
        "font-sans antialiased scroll-smooth",
        "selection:bg-primary/20 selection:text-primary-foreground",
      )}
    >
      <body className="h-screen bg-background text-foreground flex flex-col font-sans">
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
        >
          <NextIntlClientProvider locale={locale} messages={messages}>
            <DisplayCurrencyProvider
              currency={displayCurrency.currency}
              rates={displayCurrency.rates}
            >
              <Header />

              <main
                id="app-main"
                className="flex-1 flex flex-col min-h-0 overflow-y-auto"
              >
                <MainScrollReset />
                <GuestMainChrome year={copyrightYear}>{children}</GuestMainChrome>
              </main>

              <Toaster
                richColors
                position="top-right"
                closeButton
                toastOptions={{
                  duration: 5000,
                  className: "border-border",
                }}
              />
            </DisplayCurrencyProvider>
          </NextIntlClientProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}

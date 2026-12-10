import type { Metadata } from "next";
import { Geist_Mono, Inter } from "next/font/google";
import "./globals.css";
import { cn } from "@/lib/utils";
import { ThemeProvider } from "@/components/theme-provider";
import { isStagingSite } from "@/lib/staging";

// Dashboard UI text. Exposed as --font-inter so globals.css can map
// --font-sans to it without a self-referencing custom property.
const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });

// Identifiers, document numbers, and numeric code columns only.
const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Dashboard",
  description: "AIC Dashboard",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={cn(
        "h-full",
        "antialiased",
        geistMono.variable,
        "font-sans",
        inter.variable,
      )}
    >
      <body className="min-h-full flex flex-col">
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
        >
          {children}
        </ThemeProvider>
        {isStagingSite() && (
          // Floats over the page so no layout shifts; clicks pass through it.
          <div role="note" className="pointer-events-none fixed inset-x-2 bottom-2 z-[100] mx-auto w-fit rounded-md bg-red-700 px-4 py-2 text-center text-sm font-semibold text-white shadow-lg print:hidden">
            TEST SITE. Do not do real work here; entries will be erased.
          </div>
        )}
      </body>
    </html>
  );
}

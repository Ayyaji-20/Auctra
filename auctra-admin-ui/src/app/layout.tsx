import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "@/app/globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: {
    default: "Auctra Admin",
    template: "%s | Auctra Admin",
  },
  description: "Auctra's internal administration console.",
  applicationName: "Auctra Admin",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Auctra",
  },
  robots: {
    index: false,
    follow: false,
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="flex h-full flex-col font-sans">
        {children}
      </body>
    </html>
  );
}

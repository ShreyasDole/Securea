import type { Metadata } from "next";
import { Funnel_Display } from "next/font/google";
import "./globals.css";
import TopBar from "@/components/layout/TopBar";
import { UserProvider } from "@/lib/user-context";
import AuthGate from "@/components/layout/AuthGate";

const funnel = Funnel_Display({ subsets: ["latin"], variable: "--font-funnel", display: "swap" });

export const metadata: Metadata = {
  title: "SECUREA",
  description: "A Financial Twin you operate through conversation",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={funnel.variable}>
      <body className="page-wash min-h-screen">
        <UserProvider>
          <AuthGate>
            <TopBar />
            <main className="pt-14">{children}</main>
          </AuthGate>
        </UserProvider>
      </body>
    </html>
  );
}

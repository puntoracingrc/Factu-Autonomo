"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BookOpen } from "lucide-react";
import { createContext, useContext, type ReactNode } from "react";
import { manualHelpHref, resolveManualSlug } from "@/lib/manual/route-help";

type SectionTitles = Record<string, { title: string }>;
const ManualTitles = createContext<SectionTitles>({});

export function ManualTitlesProvider({
  titles,
  children,
}: {
  titles: SectionTitles;
  children: ReactNode;
}) {
  return <ManualTitles.Provider value={titles}>{children}</ManualTitles.Provider>;
}

export function FactuHelpButton() {
  const pathname = usePathname();
  const slug = resolveManualSlug(pathname);
  const href = manualHelpHref(pathname);
  const titles = useContext(ManualTitles);
  const section = slug ? titles[slug] : undefined;
  const helpTitle = section?.title ?? "Manual de usuario";

  if (!href) return null;

  return (
    <Link
      href={href}
      prefetch={false}
      className="group relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 active:scale-95"
      title={`Ayuda: ${helpTitle}`}
      aria-label={`Ayuda: ${helpTitle}. Abre el manual de usuario.`}
    >
      <BookOpen className="h-5 w-5" aria-hidden />
      <span
        aria-hidden
        className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-blue-600 text-[10px] font-bold leading-none text-white shadow-sm"
      >
        ?
      </span>
    </Link>
  );
}

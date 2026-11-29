"use client";

import Link from "next/link";
import { Camera, CheckCircle2, ChevronDown, ChevronUp, LoaderCircle, RotateCcw, ScanLine, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { BackLink } from "@/components/atoms/back-link";
import { ArLanguageSwitcher } from "@/components/everie-ar/ar-language-switcher";
import { useLanguage } from "@/context/LanguageContext";
import { Button } from "@/components/atoms/button";
import type { ArOverlay } from "@/features/ar-experience/domain/ar-experience";
import { buildScannerReferences } from "@/features/ar-experience/domain/scanner-targets";
import { useArExperience } from "@/features/ar-experience/presentation/hooks/use-ar-experience";
import { compileMindTargetImages } from "@/features/artwork/presentation/lib/compile-mind-target";
import { collectArtwork, getCurrentCollectionUser } from "@/features/collection/infrastructure/local/collection-repository";

type ScannerArtwork = {
  id: string;
  slug: string;
  title: string;
  artistName: string;
  ownerId: string | null;
  targetImageUrl: string;
  referenceImageUrls?: string[];
  overlay: ArOverlay;
};

type CollectionNote = "saved" | "sign-in" | "own" | "error" | null;

export function UniversalArViewer({ artworks, backHref = "/" }: { artworks: ScannerArtwork[]; backHref?: string }) {
  const { t, language } = useLanguage();
  const containerRef = useRef<HTMLDivElement>(null);
  const savedRef = useRef(new Set<string>());
  const activeArtworkRef = useRef<string | null>(null);
  const collapseButtonRef = useRef<HTMLButtonElement>(null);
  const expandButtonRef = useRef<HTMLButtonElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [prepared, setPrepared] = useState<{ url: string; references: ReturnType<typeof buildScannerReferences<ScannerArtwork>> } | null>(null);
  const targetBundle = prepared?.url ?? null;
  const [compileProgress, setCompileProgress] = useState(0);
  const [compileError, setCompileError] = useState<string | null>(null);
  const [matched, setMatched] = useState<ScannerArtwork | null>(null);
  const [isSheetCollapsed, setIsSheetCollapsed] = useState(false);
  const [collectionNote, setCollectionNote] = useState<CollectionNote>(null);
  const [collectionError, setCollectionError] = useState<string | null>(null);

  useEffect(() => {
    if (!artworks.length) return;
    let active = true;
    let objectUrl: string | null = null;

    const primary = artworks.map((artwork) => ({ artwork, url: artwork.targetImageUrl }));
    const references = buildScannerReferences(artworks);
    const compile = async (targets: typeof references) => ({
      references: targets,
      blob: await compileMindTargetImages(targets.map((target) => target.url), (progress) => {
        if (active) setCompileProgress(progress);
      }),
    });
    // If an optional photo is unavailable, keep the original scan working.
    void compile(references).catch((cause: unknown) => {
      if (!active || references.length === primary.length) throw cause;
      return compile(primary);
    }).then(({ blob, references: compiled }) => {
      objectUrl = URL.createObjectURL(blob);
      if (active) setPrepared({ url: objectUrl, references: compiled });
      else URL.revokeObjectURL(objectUrl);
    }).catch((cause: unknown) => {
      if (active) setCompileError(cause instanceof Error ? cause.message : "Unable to prepare artwork targets.");
    });

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [artworks, attempt]);

  const onRecognized = useCallback((index: number) => {
    const artwork = prepared?.references[index]?.artwork;
    if (!artwork) return;

    // Repeated recognitions of the same artwork should not reopen a dismissed sheet.
    if (activeArtworkRef.current !== artwork.id) setIsSheetCollapsed(false);
    activeArtworkRef.current = artwork.id;
    setMatched(artwork);
    setCollectionError(null);
    setCollectionNote(null);

    // Only genuine MindAR targetFound events reach this callback.
    if (savedRef.current.has(artwork.id)) {
      setCollectionNote("saved");
      return;
    }
    savedRef.current.add(artwork.id);

    void getCurrentCollectionUser().then(async (user) => {
      if (!user) return "sign-in" as const;
      if (artwork.ownerId && artwork.ownerId === user.id) return "own" as const;
      const result = await collectArtwork(artwork.id);
      return result.collected ? "saved" as const : "sign-in" as const;
    }).then((note) => {
      if (note !== "saved") savedRef.current.delete(artwork.id);
      if (activeArtworkRef.current === artwork.id) setCollectionNote(note);
    }).catch((cause: unknown) => {
      savedRef.current.delete(artwork.id);
      if (activeArtworkRef.current !== artwork.id) return;
      setCollectionNote("error");
      setCollectionError(cause instanceof Error ? cause.message : "Could not save the artwork to Collection.");
    });
  }, [prepared]);

  const config = useMemo(() => ({
    targetUrl: targetBundle ?? "",
    targets: (prepared?.references ?? []).map(({ artwork }, index) => ({ index, overlay: artwork.overlay })),
  }), [prepared, targetBundle]);

  const {
    status, error, cameraPermissionIssue, start, stop,
  } = useArExperience(config, onRecognized);

  const toggleRecognitionSheet = (collapsed: boolean) => {
    setIsSheetCollapsed(collapsed);
    // Preserve keyboard focus when one chevron replaces the other.
    window.requestAnimationFrame(() => {
      (collapsed ? expandButtonRef : collapseButtonRef).current?.focus({ preventScroll: true });
    });
  };

  const startScanner = () => {
    const container = containerRef.current;
    if (targetBundle && container) void start(container);
  };

  const retryPreparation = () => {
    setCompileProgress(0);
    setCompileError(null);
    setPrepared(null);
    setAttempt((value) => value + 1);
  };

  return (
    <main className="ar-fullscreen-view fixed inset-0 h-[100dvh] w-full overflow-hidden bg-[#050507] text-white">
      <div ref={containerRef} className="absolute inset-0 isolate overflow-hidden bg-black [&>video]:!max-w-none [&>video]:!max-h-none [&>video]:!z-0 [&>video]:!opacity-100 [&>video]:!visible [&>canvas]:!z-[1] [&>canvas]:pointer-events-none [&>div]:!z-[2] [&>div]:pointer-events-none" />
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_50%,transparent_32%,rgba(0,0,0,0.45))]" />

      <div className="absolute inset-x-5 top-[max(1.25rem,env(safe-area-inset-top))] z-30 flex items-start justify-between gap-4 sm:inset-x-8">
        <BackLink href={backHref} label={t(backHref === "/" ? "ar.nav.home" : "ar.common.work")} className="rounded-[4px] bg-black/45 px-3 py-2 text-white/75 backdrop-blur-md hover:text-white" />
        <div className="flex flex-col items-end gap-2 sm:flex-row sm:items-center"><span className="rounded-[4px] bg-black/40 px-3 py-2 text-[0.64rem] uppercase tracking-[0.14em] text-white/70 backdrop-blur-md">
          {status === "scanning" ? t("ar.scanner.statusLooking") : status === "found" ? t("ar.scanner.statusFound") : "EVERIE AR"}
        </span><ArLanguageSwitcher /></div>
      </div>

      {status === "scanning" && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center" aria-hidden="true">
          <div className="h-48 w-48 rounded-[16px] border border-white/25 sm:h-64 sm:w-64" />
        </div>
      )}

      {(status === "idle" || status === "error") && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#050507]/90 px-6 text-center backdrop-blur-sm">
          <div className="mx-auto w-full max-w-md">
            <ScanLine className="mx-auto size-9 text-amber-200/75" aria-hidden="true" />
            <h1 className="mt-7 font-serif text-5xl leading-none tracking-[-0.05em] sm:text-6xl">{t("ar.scanner.title")}</h1>
            <p className="mx-auto mt-5 max-w-sm text-sm leading-6 text-white/52">
              {t("ar.scanner.description")}
            </p>

            {artworks.length === 0 ? (
              <p className="mt-8 text-sm text-white/50">{t("ar.scanner.noWorks")}</p>
            ) : compileError ? (
              <div className="mt-8 space-y-4">
                <p role="alert" className="text-sm leading-6 text-rose-200/85">{language === "vi" ? t("ar.scanner.compileError") : compileError}</p>
                <Button type="button" onClick={retryPreparation} className="h-12 bg-white px-6 text-black">
                  <RotateCcw className="size-4" /> {t("ar.scanner.retryPrepare")}
                </Button>
              </div>
            ) : (
              <>
                <p className="mt-7 text-xs text-white/36">
                  {t("ar.scanner.countReady", { count: artworks.length })}
                </p>
                <Button
                  type="button"
                  disabled={!targetBundle}
                  onClick={startScanner}
                  className="mt-6 h-12 rounded-[5px] bg-white px-7 text-xs font-semibold uppercase tracking-[0.12em] text-black hover:bg-amber-100 disabled:bg-white/10 disabled:text-white/40"
                >
                  {!targetBundle ? <LoaderCircle className="size-4 animate-spin" /> : <Camera className="size-4" />}
                  {!targetBundle ? t("ar.scanner.preparing", { progress: compileProgress }) : t("ar.scanner.openCamera")}
                </Button>
              </>
            )}

            {status === "error" && error && (
              <div role="alert" className="mt-6 text-sm leading-6 text-amber-100/80">
                <TriangleAlert className="mx-auto mb-2 size-5" />
                {language === "vi" ? t("ar.viewer.cameraError") : error}
                {cameraPermissionIssue ? (
                  <p className="mt-3 text-xs text-white/50">{t("ar.scanner.iphoneHelp")}</p>
                ) : null}
              </div>
            )}
            <p className="mt-8 text-xs leading-5 text-white/32">
              {t("ar.scanner.permissionNote")}
            </p>
          </div>
        </div>
      )}

      {status === "starting" && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-black/65">
          <LoaderCircle className="size-8 animate-spin text-amber-200" aria-label={t("ar.scanner.starting")} />
        </div>
      )}

      {matched && status !== "error" && (
        <>
          <div
            role="status"
            aria-live="polite"
            aria-hidden={isSheetCollapsed}
            inert={isSheetCollapsed}
            className={[
              "absolute inset-x-4 bottom-[max(1rem,env(safe-area-inset-bottom))] z-30 mx-auto max-w-md rounded-[7px] bg-[#08080c]/90 p-4 shadow-[0_20px_70px_rgba(0,0,0,0.4)] ring-1 ring-inset ring-white/10 backdrop-blur-xl sm:p-5",
              "transition-[transform,opacity] duration-[360ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
              isSheetCollapsed ? "pointer-events-none translate-y-[calc(100%+4rem)] opacity-0" : "translate-y-0 opacity-100",
            ].join(" ")}
          >
            <button
              ref={collapseButtonRef}
              type="button"
              aria-label={t("ar.scanner.collapse")}
              aria-expanded={!isSheetCollapsed}
              onClick={() => toggleRecognitionSheet(true)}
              className="absolute left-1/2 top-0 z-10 flex h-9 w-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-[#08080c]/95 text-white/80 shadow-lg backdrop-blur-xl transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-100"
            >
              <ChevronDown aria-hidden="true" className="size-5" />
            </button>
            <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-amber-100" />
            <div className="min-w-0 flex-1">
              <p className="font-serif text-2xl leading-none">{matched.title}</p>
              <p className="mt-1 text-xs text-white/45">{t("ar.common.by", { name: matched.artistName })}</p>
              <p className="mt-3 text-xs leading-5 text-white/60">
                {collectionNote === "saved" ? t("ar.scanner.saved") :
                  collectionNote === "own" ? t("ar.scanner.own") :
                  collectionNote === "sign-in" ? t("ar.scanner.signInToSave") :
                  collectionNote === "error" ? (language === "vi" ? t("ar.scanner.collectionError") : collectionError) :
                  t("ar.scanner.checking")}
              </p>
              <div className="mt-4 flex flex-wrap gap-5 text-xs font-medium">
                <Link href={`/art/${matched.slug}`} className="text-white/80 underline underline-offset-4">{t("ar.common.viewWork")}</Link>
                {collectionNote === "sign-in" ? (
                  <Link href="/login?next=%2Far" className="text-amber-100 underline underline-offset-4">{t("ar.common.signIn")}</Link>
                ) : collectionNote === "saved" ? (
                  <Link href="/collection" className="text-amber-100 underline underline-offset-4">{t("ar.common.collection")}</Link>
                ) : null}
                <button type="button" onClick={() => { activeArtworkRef.current = null; setMatched(null); setIsSheetCollapsed(false); setCollectionNote(null); void stop(); }} className="text-white/45 underline underline-offset-4 hover:text-white">{t("ar.scanner.closeCamera")}</button>
              </div>
            </div>
          </div>
          </div>
          <button
            ref={expandButtonRef}
            type="button"
            aria-label={t("ar.scanner.expand")}
            aria-expanded={!isSheetCollapsed}
            aria-hidden={!isSheetCollapsed}
            tabIndex={isSheetCollapsed ? 0 : -1}
            onClick={() => toggleRecognitionSheet(false)}
            className={[
              "absolute bottom-[max(1rem,env(safe-area-inset-bottom))] left-1/2 z-30 flex h-11 w-16 -translate-x-1/2 items-center justify-center rounded-full border border-white/15 bg-[#08080c]/90 text-white/85 shadow-[0_12px_35px_rgba(0,0,0,0.48)] backdrop-blur-xl transition-[transform,opacity] duration-[360ms] ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-white/15 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-100 motion-reduce:transition-none",
              isSheetCollapsed ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-6 opacity-0",
            ].join(" ")}
          >
            <ChevronUp aria-hidden="true" className="size-5" />
          </button>
        </>
      )}
    </main>
  );
}

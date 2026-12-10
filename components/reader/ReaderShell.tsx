'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { SettingsSheet } from '@/components/ui/SettingsSheet';
import { TranslationPicker } from '@/components/ui/TranslationPicker';
import { CHANGE_EVENT, markRead, markUnread, readProgress, writeLast } from '@/lib/store';
import { animationsOn, paperCover, reveal, transition } from '@/lib/transition';
import type { SectionTheme } from '@/lib/data';
import type { PageNav } from '@/lib/nav';
import styles from './reader.module.css';

/** The sub-theme a passage was opened from (`?theme=`), read from the address on the client. */
function themeInAddress(): string | null {
  const sub = new URLSearchParams(window.location.search).get('theme');
  return sub && /^[a-z]+-[a-z]+$/.test(sub) ? sub : null;
}
/** The connection a passage was opened from (`?thread=`, Phase 4). */
function threadInAddress(): string | null {
  const id = new URLSearchParams(window.location.search).get('thread');
  return id && /^[a-z0-9-]+$/.test(id) ? id : null;
}

/** A target inside a closed fold (a skipped or skimmed passage) is opened so it can be seen. */
function revealTarget() {
  const id = decodeURIComponent(window.location.hash.slice(1));
  const el = id ? document.getElementById(id) : null;
  if (!el) return;
  let closed = false;
  for (let d = el.closest('details'); d; d = d.parentElement?.closest('details') ?? null)
    if (!d.open) {
      d.open = true;
      closed = true;
    }
  if (closed) el.scrollIntoView({ block: 'start' });
}
function subscribeToAddress(cb: () => void) {
  window.addEventListener('popstate', cb);
  return () => window.removeEventListener('popstate', cb);
}

/** One brief haptic tick where the device supports it (Android; iOS Safari has no vibration). */
function tick() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  try {
    navigator.vibrate?.(12);
  } catch {
    /* not allowed here */
  }
}

export interface ReaderShellProps {
  id: string;
  kind: 'section' | 'bridge';
  heading: string; // top bar text
  bookId?: string;
  bookName?: string;
  /** Is this page a stop on the path (counts toward progress)? */
  stop: boolean;
  /**
   * A library section (Phase 5): its reading goes to the library's own ledger; it is never a stop
   * on the path and never the path's "Continue" place.
   */
  library?: boolean;
  /** The sub-themes this section belongs to (Phase 6), for the breadcrumb back to a theme. */
  themes?: SectionTheme[];
  /** Connections with an end here (Phase 4), for the breadcrumb back along a thread. */
  threads?: { id: string; label: string; href: string; display: string }[];
  nav: PageNav;
  children: ReactNode;
}

/**
 * The marker: the chapter and verse of the first verse below the top bar, placed down the right
 * edge in step with the reading (above the Bible tab), hidden where the page has no verses. The
 * read check (owner, 2026-12-10) rides just below it and never hides, so it stays at hand through
 * the threads and notes at the foot of the page.
 */
const CHECK_GAP = 40;
function placeWhere(el: HTMLDivElement | null, t: number, check: HTMLElement | null) {
  const top = 64;
  // Both stay above the Bible tab, at 28% from the foot of the screen.
  const bottom = window.innerHeight * 0.72 - 64 - CHECK_GAP;
  const y = Math.round(top + t * Math.max(0, bottom - top));
  if (check) check.style.transform = `translateY(${y + CHECK_GAP}px)`;
  if (!el) return;
  let cv = '';
  for (const v of document.querySelectorAll<HTMLElement>('article [data-cv]')) {
    const r = v.getBoundingClientRect();
    if (r.height && r.bottom > 72) {
      cv = v.dataset.cv!;
      break;
    }
  }
  const label = el.querySelector<HTMLElement>('[data-where-cv]');
  if (label && label.textContent !== cv) label.textContent = cv;
  el.toggleAttribute('data-empty', !cv);
  el.style.transform = `translateY(${y}px)`;
}

export function ReaderShell({
  id,
  kind,
  heading,
  bookId,
  bookName,
  stop,
  library = false,
  themes = [],
  threads = [],
  nav,
  children,
}: ReaderShellProps) {
  // Only path pages set the Vault's Continue/Resume position.
  const keepsPlace = kind === 'section' && !library;
  // Library sections count too, in their own ledger, never the path's (Phase 5).
  const tracked = stop || library;
  const ledger = library ? 'library' : 'progress';
  const router = useRouter();
  // Opened from a constellation (`?theme=<sub-theme>`): up leads back to that sub-theme in the
  // Vault's Themes view, to pick another passage from it (owner, 2026-11-14).
  const fromTheme = useSyncExternalStore(subscribeToAddress, themeInAddress, () => null);
  // Up a level: a section returns to its book's map (or its theme); a bridge to all books.
  const crumb = fromTheme ? (themes.find((t) => t.id === fromTheme) ?? null) : null;
  // Arrived along a thread (`?thread=<id>`, Phase 4): the way back to the passage it came from.
  const fromThread = useSyncExternalStore(subscribeToAddress, threadInAddress, () => null);
  const threadBack = fromThread ? (threads.find((t) => t.id === fromThread) ?? null) : null;
  const upHref = fromTheme ? `/?theme=${fromTheme}` : bookId ? `/book/${bookId}/` : '/';
  // Up to the book's map: the page shrinks back into its station there (see BookMap).
  const goUp = useCallback(
    (e?: { preventDefault: () => void }) => {
      if (!bookId || fromTheme || !animationsOn()) {
        if (!e) router.push(upHref);
        return;
      }
      e?.preventDefault();
      paperCover(id, getComputedStyle(document.body).backgroundColor);
      router.push(upHref);
    },
    [bookId, fromTheme, id, router, upHref],
  );
  const [hidden, setHidden] = useState(false);
  const [scrolled, setScrolled] = useState(0);
  const [done, setDone] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const whereRef = useRef<HTMLDivElement>(null);
  const checkRef = useRef<HTMLButtonElement>(null);

  // Focus the page heading after every navigation (PLAN §10 accessibility), and mark the page as
  // interactive (tests wait for this before using the keyboard).
  useEffect(() => {
    document.querySelector<HTMLElement>('#page-heading')?.focus({ preventScroll: true });
    document.documentElement.dataset.reader = id;
    revealTarget();
    // Arriving from a book's map: the page that grew out of the station fades to show the verses.
    if (transition.pending?.kind === 'paper-in') void reveal();
  }, [id]);

  // Progress: the read state and the "Continue" position. A reading is marked read only by the
  // reader's own check (owner, 2026-12-10), never by opening it or scrolling to its end.
  useEffect(() => {
    let was = readProgress(ledger)[id] ?? null;
    const sync = () => {
      const now = readProgress(ledger)[id] ?? null;
      // A short tick on phones when a stop completes during this visit (off under reduced motion).
      if (!was && now && tracked) tick();
      was = now;
      setDone(now);
    };
    sync();
    window.addEventListener(CHANGE_EVENT, sync);
    if (keepsPlace) writeLast({ sectionId: id });
    return () => window.removeEventListener(CHANGE_EVENT, sync);
  }, [id, keepsPlace, tracked, ledger]);

  // A verse reached by its link inside a closed fold is shown (threads, themes, shared links).
  useEffect(() => {
    window.addEventListener('hashchange', revealTarget);
    return () => window.removeEventListener('hashchange', revealTarget);
  }, []);

  // Top bar hides while scrolling down and returns on scroll up; gold hairline tracks progress.
  useEffect(() => {
    let lastY = window.scrollY;
    let frame = 0;
    let lastSaved = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const y = window.scrollY;
        const max = document.documentElement.scrollHeight - window.innerHeight;
        const t = max > 0 ? Math.min(1, y / max) : 1;
        setScrolled(t);
        placeWhere(whereRef.current, t, checkRef.current);
        setHidden(y > lastY && y > 80);
        lastY = y;
        const now = Date.now();
        if (keepsPlace && now - lastSaved > 1500) {
          lastSaved = now;
          const verse = [...document.querySelectorAll<HTMLElement>('[data-verse]')].find(
            (el) => el.getBoundingClientRect().bottom > 72,
          );
          if (verse?.dataset.verse) writeLast({ sectionId: id, verse: verse.dataset.verse });
        }
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    // The marker's first place, and again when the words change (the other Bible, a fold opened).
    onScroll();
    window.addEventListener(CHANGE_EVENT, onScroll);
    document.addEventListener('toggle', onScroll, true);
    return () => {
      window.removeEventListener(CHANGE_EVENT, onScroll);
      document.removeEventListener('toggle', onScroll, true);
      window.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(frame);
    };
  }, [id, keepsPlace]);

  // Verse links (P2.4): tapping a verse number copies a link to that verse.
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    let hide = 0;
    const onClick = (e: MouseEvent) => {
      const a = (e.target as HTMLElement | null)?.closest<HTMLAnchorElement>('a.verse-link');
      if (!a || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      const hash = a.getAttribute('href')!;
      const [, c, v] = hash.match(/^#v-(\d+)-(\d+)/) ?? [];
      const url = `${window.location.origin}${window.location.pathname}${hash}`;
      window.history.replaceState(window.history.state, '', hash);
      const say = (msg: string) => {
        setCopied(msg);
        window.clearTimeout(hide);
        hide = window.setTimeout(() => setCopied(null), 2200);
      };
      const label = c ? `${c}:${v}` : 'this verse';
      if (navigator.clipboard?.writeText) {
        navigator.clipboard
          .writeText(url)
          .then(() => say(`Link to ${label} copied`))
          .catch(() => say(`Link to ${label} is in the address bar`));
      } else say(`Link to ${label} is in the address bar`);
    };
    document.addEventListener('click', onClick);
    return () => {
      document.removeEventListener('click', onClick);
      window.clearTimeout(hide);
    };
  }, []);

  // Keyboard: ← previous, → next, Esc up a level.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || settingsOpen) return;
      // A dialog (a verse's threads) takes the keys while it is open: Esc closes it.
      if (document.querySelector('dialog[open]')) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA'].includes(t.tagName))) return;
      if (e.key === 'ArrowRight' && nav.next) router.push(nav.next.href);
      else if (e.key === 'ArrowLeft' && nav.prev) router.push(nav.prev.href);
      else if (e.key === 'Escape') goUp();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [nav, router, settingsOpen, goUp]);

  const next = nav.next;
  return (
    <>
      <header className={`${styles.topbar} ${hidden ? styles.topbarHidden : ''}`}>
        <Link
          href={upHref}
          onClick={goUp}
          className={styles.up}
          aria-label={
            fromTheme ? 'Back to the theme' : bookId ? `${bookName ?? 'Book'} map` : 'All books'
          }
        >
          <span aria-hidden="true">←</span>
        </Link>
        <p className={styles.topTitle}>{heading}</p>
        <button
          type="button"
          className={styles.iconButton}
          onClick={() => setSettingsOpen(true)}
          aria-label="Reading settings"
        >
          Aa
        </button>
        <span
          className={styles.hairline}
          style={{ transform: `scaleX(${scrolled})` }}
          aria-hidden="true"
        />
      </header>
      <SettingsSheet open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      {/* Where you are (owner, 2026-11-18): the chapter and verse at the top of the screen, on a
          marker that slides down the right edge as you read. */}
      <div ref={whereRef} className={styles.where} aria-hidden="true" data-testid="reader-where">
        <span className={styles.whereBook}>{bookName?.replace(/\s*\(excursion\)$/, '')}</span>{' '}
        <span data-where-cv />
      </div>
      {/* The read check (owner, 2026-12-10): a box the reader ticks when done, riding down the
          right edge below the marker and staying in view to the end of the page. */}
      {tracked ? (
        <button
          ref={checkRef}
          type="button"
          role="checkbox"
          aria-checked={!!done}
          aria-label="Mark as read"
          className={styles.readCheck}
          data-testid="read-check"
          data-done={done ? '' : undefined}
          onClick={() => (done ? markUnread(id, ledger) : markRead(id, ledger))}
        >
          <span className={styles.readBox} aria-hidden="true" />
          <span className={styles.readCheckLabel} aria-hidden="true">
            {done ? 'Read' : 'Mark read'}
          </span>
        </button>
      ) : null}
      {/* Which Bible, from anywhere in the reading (owner, 2026-11-17): a tab on the right edge,
          clear of the text and of the pills at the foot of the screen. */}
      <TranslationPicker className={styles.translationTab} testId="reader-translation" abbr />
      <p className={styles.toast} role="status" aria-live="polite" data-testid="copied">
        {copied}
      </p>

      {/* Opened from a constellation: where it came from, and the way back to it. */}
      {/* Arrived along a thread: the way back stays in view while reading here. */}
      {threadBack ? (
        <nav
          className={`${styles.threadBack} ${hidden ? styles.threadBackHidden : ''}`}
          aria-label="Thread"
          data-testid="thread-breadcrumb"
        >
          <Link href={threadBack.href} data-testid="thread-back">
            <span aria-hidden="true">← </span>Back to {threadBack.display}
          </Link>
          <span className={styles.threadBackLabel}>{threadBack.label}</span>
        </nav>
      ) : null}
      {/* Opened from a constellation: the same pill leads back to the sub-theme, wherever the
          passage was scrolled to (the breadcrumb above is out of sight at a verse lower down). */}
      {fromTheme && !threadBack ? (
        <nav
          className={`${styles.threadBack} ${hidden ? styles.threadBackHidden : ''}`}
          aria-label="Theme"
          data-testid="theme-back-pill"
        >
          <Link href={upHref} data-testid="theme-back">
            <span aria-hidden="true">← </span>Back to {crumb?.title ?? 'the theme'}
          </Link>
          {crumb ? <span className={styles.threadBackLabel}>{crumb.themeTitle}</span> : null}
        </nav>
      ) : null}
      {crumb && !threadBack ? (
        <nav className={styles.crumb} aria-label="Breadcrumb" data-testid="theme-breadcrumb">
          <span className="label">Themes</span>
          <span aria-hidden="true"> › </span>
          <span>{crumb.themeTitle}</span>
          <span aria-hidden="true"> › </span>
          <Link href={upHref} data-testid="breadcrumb-subtheme">
            {crumb.title}
          </Link>
        </nav>
      ) : null}
      {children}

      <nav className={styles.pathNav} aria-label={library ? 'Library' : 'Reading path'}>
        {tracked && done ? (
          <p className={styles.readState} data-testid="read-state">
            <span className={styles.readMark}>Read</span>
          </p>
        ) : null}
        {next ? (
          <Link
            href={next.href}
            className={styles.nextCard}
            data-testid="next-link"
            data-next={next.id}
          >
            <span className="label">{next.kind === 'bridge' ? 'Next · Bridge' : 'Next'}</span>
            <span className={`display ${styles.nextTitle}`}>{next.title}</span>
            <span className={styles.nextMeta}>
              {next.kind === 'section' && next.bookId !== bookId ? `${next.bookName} · ` : ''}
              {next.minutes
                ? `${next.minutes} min`
                : next.kind === 'bridge'
                  ? 'Between the books'
                  : ''}
            </span>
          </Link>
        ) : library ? (
          <div className={styles.nextCard} data-testid="library-end">
            <span className="label">The end of the library</span>
            <span className={`display ${styles.nextTitle}`}>The last book of the Bible.</span>
            <Link href="/path/">Back to the path</Link>
          </div>
        ) : (
          <div className={styles.nextCard} data-testid="path-end">
            <span className="label">The end of the path</span>
            <span className={`display ${styles.nextTitle}`}>The story is left open.</span>
            <Link href="/">Back to all books</Link>
          </div>
        )}
        {nav.detours.map((d) => (
          <Link key={d.id} href={d.href} className={styles.detour} data-testid="detour-link">
            <span className="label">Optional detour</span>
            <span className={styles.detourTitle}>
              {d.bookId !== bookId ? `${d.bookName?.replace(/\s*\(excursion\)$/, '')} · ` : ''}
              {d.title}
            </span>
            {d.minutes ? <span className={styles.nextMeta}>{d.minutes} min</span> : null}
          </Link>
        ))}
        {nav.prev ? (
          <Link href={nav.prev.href} className={styles.prev} data-testid="prev-link">
            ← {nav.prev.title}
            {nav.prev.kind === 'section' && nav.prev.bookId !== bookId
              ? ` · ${nav.prev.bookName}`
              : ''}
          </Link>
        ) : null}
        {bookName ? (
          <p className={styles.keys}>
            Keys: ← previous · → next · Esc {fromTheme ? 'theme' : 'book map'}
          </p>
        ) : null}
      </nav>
    </>
  );
}

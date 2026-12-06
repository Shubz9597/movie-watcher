import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  Activity,
  ArrowLeft,
  Captions,
  Maximize,
  Minimize,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { LoadingOverlay } from './components/LoadingOverlay';
import { SubtitleMenu } from './components/SubtitleMenu';
import { SyncMenu } from './components/SyncMenu';
import { TorrentHealthMenu } from './components/TorrentHealthMenu';
import type { MediaTracksState, PlaybackIdentity, PlayerBridge, PlayerState, SkipSegment, SubtitleState, SubtitleTrack, TorrentHealth } from './types';
import { clamp, episodeCodeFromIdentity, formatTime, skipSegmentsFromPayload } from './player-utils';
import { planTracks, playerTracks, type PlayerTrack } from '../lib/player-tracks';
import { readShowPlaybackPrefs, saveShowPlaybackPrefs, styleOfTrack, subtitleTrackFor, type ShowPlaybackPrefs } from '../lib/subtitle-style';
import { savedSubtitleOffset, saveSubtitleOffset, subtitleOffsetKey } from '../lib/subtitle-offsets';
import { trackStall, type StallClock } from './stall';
import { audioDisplayNames, languageNameForCode, trackDisplayNames, trackLanguageName } from '../lib/track-labels';
import { skipActionAt } from '../lib/skip-action';

const HUD_AUTO_HIDE_MS = 2600;
const INITIAL_SKIP_PROMPT_MS = 5000;
const POLL_INTERVAL_MS = 250;
const EMPTY_SUBTITLE_STATE: SubtitleState = { status: 'loading', source: 'none', tracks: [], message: '', providerConfigured: true };
const EMPTY_MEDIA_TRACKS: MediaTracksState = { status: 'loading', audio: [], subtitles: [] };
// Subtitle text size in mpv units (720 = the window height); the phone's
// look, a little larger for a screen across the room.
const SUBTITLE_SIZE_KEY = 'torwatch_desktop_subtitle_size';
const SUBTITLE_SIZES = [26, 30, 34, 38, 42, 48, 54];
const DEFAULT_SUBTITLE_SIZE = 34;
const SUBTITLE_LANG = 'en';

function savedSubtitleSize(): number {
  try {
    const value = Number(window.localStorage.getItem(SUBTITLE_SIZE_KEY));
    return SUBTITLE_SIZES.includes(value) ? value : DEFAULT_SUBTITLE_SIZE;
  } catch {
    return DEFAULT_SUBTITLE_SIZE;
  }
}

// The online subtitles' language, kept between videos (the phone's picker).
const ONLINE_LANGUAGE_KEY = 'torwatch_online_subtitle_language';

function savedOnlineLanguage(): string {
  try {
    const value = window.localStorage.getItem(ONLINE_LANGUAGE_KEY) || '';
    return /^[a-z]{2}$/.test(value) ? value : SUBTITLE_LANG;
  } catch {
    return SUBTITLE_LANG;
  }
}

type MenuName = 'health' | 'subtitle' | 'sync' | null;

type Props = {
  bridge: PlayerBridge;
};

const DEFAULT_PLAYER_STATE: PlayerState = {
  time: 0,
  duration: 0,
  paused: true,
  volume: 1,
  mute: false,
  buffering: false,
  audioDelay: 0,
  subtitleDelay: 0,
};

export function PlayerControlsApp({ bridge }: Props) {
  const [state, setState] = useState<PlayerState>(DEFAULT_PLAYER_STATE);
  const [identity, setIdentity] = useState<PlaybackIdentity>({ title: 'TorWatch' });
  const [hudVisible, setHudVisible] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [playbackStarted, setPlaybackStarted] = useState(false);
  const [loadingState, setLoadingState] = useState({ status: 'Finding peers', percentage: 0, failed: false });
  const [skipSegments, setSkipSegments] = useState<SkipSegment[]>([]);
  const [skipPromptDismissed, setSkipPromptDismissed] = useState(false);
  const [skipPromptRevealed, setSkipPromptRevealed] = useState(false);
  const [skipSeekInFlight, setSkipSeekInFlight] = useState(false);
  const [activeMenu, setActiveMenu] = useState<MenuName>(() => (
    new URLSearchParams(location.search).get('subtitles') === 'missing' ? 'subtitle' : null
  ));
  const [subtitleState, setSubtitleState] = useState<SubtitleState>(EMPTY_SUBTITLE_STATE);
  const [activeSubtitleUrl, setActiveSubtitleUrl] = useState<string | null>(null);
  const [loadingSubtitleUrl, setLoadingSubtitleUrl] = useState<string | null>(null);
  const [health, setHealth] = useState<TorrentHealth>({});
  const [aspectToast, setAspectToast] = useState('');
  const [bufferingReason, setBufferingReason] = useState('Buffering');
  const hideTimerRef = useRef<number | null>(null);
  const aspectToastTimerRef = useRef<number | null>(null);
  const dragPointerIdRef = useRef<number | null>(null);
  const pendingDragPointRef = useRef<{ screenX: number; screenY: number } | null>(null);
  const dragFrameRef = useRef<number>(0);
  const subtitleSelectionRef = useRef(0);
  const skipPromptTimerRef = useRef<number | null>(null);
  // The video's own tracks (from the server, numbered as mpv numbers them)
  // and the choices made among them.
  const [mediaTracks, setMediaTracks] = useState<MediaTracksState>(EMPTY_MEDIA_TRACKS);
  const [selectedAudio, setSelectedAudio] = useState<number | null>(null);
  const [selectedEmbeddedSub, setSelectedEmbeddedSub] = useState<number | null>(null);
  const [matchedDubUrl, setMatchedDubUrl] = useState<string | null>(null);
  const [subtitleSize, setSubtitleSize] = useState(savedSubtitleSize);
  const [onlineLanguage, setOnlineLanguage] = useState(savedOnlineLanguage);
  // Until the viewer picks subtitles here, they follow the audio (as on the
  // phone); the show's remembered audio applies once per video.
  const subtitleAutoRef = useRef(true);
  const audioPlannedRef = useRef(false);
  const matchedLookupRef = useRef(false);
  const bottomPanelRef = useRef<HTMLDivElement>(null);
  const playbackGenerationRef = useRef(0);

  const episodeCode = identity.episodeCode || episodeCodeFromIdentity(identity.season, identity.episode);
  const episodeLabel = identity.episodeLabel || (
    episodeCode && Number.isInteger(identity.season) && Number.isInteger(identity.episode)
      ? `Season ${identity.season}, Episode ${identity.episode}`
      : ''
  );

  const activeSkipSegment = useMemo(() => {
    if (!playbackStarted || skipPromptDismissed || !skipPromptRevealed) return null;
    const currentTime = Number(state.time) || 0;
    const priority = { recap: 0, intro: 1, credits: 2 };
    return skipSegments
      .filter((segment) => currentTime >= segment.start && currentTime < segment.end - 0.5)
      .sort((left, right) => priority[left.type] - priority[right.type])[0] || null;
  }, [playbackStarted, skipPromptDismissed, skipPromptRevealed, skipSegments, state.time]);

  const showHud = useCallback(() => {
    setHudVisible(true);
    if (playbackStarted && skipSegments.length > 0) setSkipPromptRevealed(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      if (activeMenu === null && playbackStarted && !state.paused) setHudVisible(false);
    }, HUD_AUTO_HIDE_MS);
  }, [activeMenu, playbackStarted, skipSegments.length, state.paused]);

  const invokeSafely = useCallback(async <T,>(channel: string, ...args: unknown[]): Promise<T | null> => {
    try {
      return await bridge.invoke<T>(channel, ...args);
    } catch (error) {
      console.error('[PlayerControls]', error);
      return null;
    }
  }, [bridge]);

  const stopPlayback = useCallback(async () => {
    await invokeSafely('mpv:stop');
  }, [invokeSafely]);

  const togglePlay = useCallback(async () => {
    const nextPaused = !state.paused;
    setState((current) => ({ ...current, paused: nextPaused }));
    const result = await invokeSafely<{ ok: boolean; error?: string }>('mpv:pause', nextPaused);
    if (!result?.ok) setState((current) => ({ ...current, paused: !nextPaused }));
  }, [invokeSafely, state.paused]);

  const seekRelative = useCallback(async (seconds: number) => {
    await invokeSafely('mpv:seek', seconds, true);
    showHud();
  }, [invokeSafely, showHud]);

  const seekAbsolute = useCallback(async (seconds: number) => {
    const target = clamp(seconds, 0, state.duration || 0);
    setState((current) => ({ ...current, time: target }));
    await invokeSafely('mpv:seek', target, false);
    showHud();
  }, [invokeSafely, showHud, state.duration]);

  const setVolume = useCallback(async (volume: number) => {
    const nextVolume = clamp(volume, 0, 1);
    setState((current) => ({ ...current, volume: nextVolume, mute: nextVolume === 0 }));
    await invokeSafely('mpv:setVolume', nextVolume);
  }, [invokeSafely]);

  const toggleMute = useCallback(async () => {
    const nextMute = !state.mute;
    setState((current) => ({ ...current, mute: nextMute }));
    await invokeSafely('mpv:setMute', nextMute);
  }, [invokeSafely, state.mute]);

  // The subtitle showing now, for remembering its timing (see below).
  const subtitleOffsetKeyRef = useRef<string | null>(null);

  const setSyncDelay = useCallback(async (kind: 'audio' | 'subtitle', value: number) => {
    const next = Math.round(clamp(value, -30, 30) * 10) / 10;
    const field = kind === 'audio' ? 'audioDelay' : 'subtitleDelay';
    const channel = kind === 'audio' ? 'mpv:setAudioDelay' : 'mpv:setSubtitleDelay';
    setState((current) => ({ ...current, [field]: next }));
    if (kind === 'subtitle') saveSubtitleOffset(subtitleOffsetKeyRef.current, next);
    await invokeSafely(channel, next);
  }, [invokeSafely]);

  const toggleFullscreen = useCallback(async () => {
    const result = await invokeSafely<{ ok: boolean; fullscreen?: boolean }>('window:toggleFullscreen');
    if (result?.ok && typeof result.fullscreen === 'boolean') setIsFullscreen(result.fullscreen);
  }, [invokeSafely]);

  const cycleAspect = useCallback(async () => {
    const result = await invokeSafely<{ ok: boolean; label?: string }>('mpv:cycleAspect');
    if (result?.ok) {
      setAspectToast(`Aspect - ${result.label || 'Changed'}`);
      if (aspectToastTimerRef.current) window.clearTimeout(aspectToastTimerRef.current);
      aspectToastTimerRef.current = window.setTimeout(() => setAspectToast(''), 1400);
    }
  }, [invokeSafely]);

  // Each video lists online subtitles in the language chosen last.
  useEffect(() => {
    if (onlineLanguage !== SUBTITLE_LANG) void invokeSafely('mpv:subtitleLanguage', onlineLanguage);
  }, [identity.showKey, identity.episodeCode, onlineLanguage, invokeSafely]);

  const rememberForShow = useCallback((patch: ShowPlaybackPrefs) => {
    saveShowPlaybackPrefs(identity.showKey ?? null, patch);
  }, [identity.showKey]);

  const loadSubtitleFile = useCallback(async (url: string, format: string) => {
    const selection = subtitleSelectionRef.current + 1;
    subtitleSelectionRef.current = selection;
    setLoadingSubtitleUrl(url);
    const result = await invokeSafely<{ ok: boolean; error?: string }>('mpv:loadSub', { url, format });
    if (selection !== subtitleSelectionRef.current) return;
    setLoadingSubtitleUrl(null);
    if (result?.ok) {
      setActiveSubtitleUrl(url);
      setSelectedEmbeddedSub(null);
      void invokeSafely('mpv:subtitleLayout', { boxAss: false });
    }
  }, [invokeSafely]);

  const showEmbeddedSubtitle = useCallback(async (track: PlayerTrack | null) => {
    subtitleSelectionRef.current += 1;
    setLoadingSubtitleUrl(null);
    await invokeSafely('mpv:setSub', track ? track.id : -1);
    if (track) void invokeSafely('mpv:subtitleLayout', { boxAss: !track.styled });
    setSelectedEmbeddedSub(track ? track.id : null);
    setActiveSubtitleUrl(null);
  }, [invokeSafely]);

  const chooseSubtitle = useCallback(async (track: SubtitleTrack) => {
    subtitleAutoRef.current = false;
    rememberForShow({ subtitle: 'regular' });
    await loadSubtitleFile(track.url, track.format || 'srt');
  }, [loadSubtitleFile, rememberForShow]);

  const disableSubtitles = useCallback(async () => {
    subtitleAutoRef.current = false;
    rememberForShow({ subtitle: 'off' });
    await showEmbeddedSubtitle(null);
  }, [rememberForShow, showEmbeddedSubtitle]);

  const chooseEmbeddedSubtitle = useCallback(async (track: PlayerTrack) => {
    subtitleAutoRef.current = false;
    rememberForShow({ subtitle: styleOfTrack(track.label) });
    await showEmbeddedSubtitle(track);
  }, [rememberForShow, showEmbeddedSubtitle]);

  const chooseAudio = useCallback(async (track: PlayerTrack) => {
    audioPlannedRef.current = true;
    const language = trackLanguageName(track.label);
    if (language) rememberForShow({ audioLanguage: language });
    const result = await invokeSafely<{ ok: boolean }>('mpv:setAudio', track.id);
    if (result?.ok) setSelectedAudio(track.id);
  }, [invokeSafely, rememberForShow]);

  const chooseMatchedDub = useCallback(async () => {
    if (!matchedDubUrl) return;
    subtitleAutoRef.current = false;
    rememberForShow({ subtitle: 'dub' });
    await loadSubtitleFile(matchedDubUrl, 'vtt');
  }, [loadSubtitleFile, matchedDubUrl, rememberForShow]);

  const changeSubtitleSize = useCallback((step: number) => {
    setSubtitleSize((current) => {
      const index = SUBTITLE_SIZES.indexOf(current);
      const next = SUBTITLE_SIZES[clamp((index < 0 ? SUBTITLE_SIZES.indexOf(DEFAULT_SUBTITLE_SIZE) : index) + step, 0, SUBTITLE_SIZES.length - 1)];
      try { window.localStorage.setItem(SUBTITLE_SIZE_KEY, String(next)); } catch { /* not remembered */ }
      return next;
    });
  }, []);

  const configureOpenSubtitles = useCallback(async (apiKey: string) => {
    const result = await invokeSafely<{ ok: boolean; error?: string }>('subtitles:configure-provider', apiKey);
    return result || { ok: false, error: 'OpenSubtitles could not be connected.' };
  }, [invokeSafely]);

  const openOpenSubtitlesGuide = useCallback(() => {
    void invokeSafely('setup:open-opensubtitles-guide');
  }, [invokeSafely]);

  const sendPendingDrag = useCallback(() => {
    dragFrameRef.current = 0;
    if (!pendingDragPointRef.current) return;
    bridge.send('window:dragMove', pendingDragPointRef.current);
    pendingDragPointRef.current = null;
  }, [bridge]);

  const beginWindowDrag = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (isFullscreen) return;
    dragPointerIdRef.current = event.pointerId;
    event.currentTarget.setPointerCapture(event.pointerId);
    bridge.send('window:dragStart', { screenX: event.screenX, screenY: event.screenY });
  }, [bridge, isFullscreen]);

  const moveWindowDrag = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (dragPointerIdRef.current !== event.pointerId) return;
    pendingDragPointRef.current = { screenX: event.screenX, screenY: event.screenY };
    if (!dragFrameRef.current) dragFrameRef.current = window.requestAnimationFrame(sendPendingDrag);
  }, [sendPendingDrag]);

  const endWindowDrag = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (dragPointerIdRef.current !== event.pointerId) return;
    if (pendingDragPointRef.current) bridge.send('window:dragMove', pendingDragPointRef.current);
    pendingDragPointRef.current = null;
    dragPointerIdRef.current = null;
    bridge.send('window:dragEnd');
  }, [bridge]);

  useEffect(() => {
    window.renderPlaybackIdentity = (data: unknown) => {
      const next = data && typeof data === 'object' ? data as PlaybackIdentity : {};
      flushSync(() => {
        setIdentity({ title: 'Playing', ...next });
      });
    };
    return () => {
      delete window.renderPlaybackIdentity;
    };
  }, []);

  useEffect(() => {
    const unsubscribe = [
      bridge.on('mpv:fullscreen', (fullscreen) => setIsFullscreen(Boolean(fullscreen))),
      bridge.on('mpv:title', (title) => setIdentity((current) => ({ ...current, title: String(title || 'Playing') }))),
      bridge.on('mpv:identity', (data) => window.renderPlaybackIdentity?.(data)),
      bridge.on('mpv:skipSegments', (data) => setSkipSegments(skipSegmentsFromPayload(data) as SkipSegment[])),
      bridge.on('mpv:loadingMeta', (data) => {
        window.renderPlaybackIdentity?.(data);
        setPlaybackStarted(false);
        setHudVisible(true);
        setState(DEFAULT_PLAYER_STATE);
        setSkipSegments([]);
        setSkipPromptDismissed(false);
        setSkipPromptRevealed(false);
        setActiveMenu(null);
        setSubtitleState(EMPTY_SUBTITLE_STATE);
        subtitleSelectionRef.current += 1;
        setActiveSubtitleUrl(null);
        setLoadingSubtitleUrl(null);
        setMediaTracks(EMPTY_MEDIA_TRACKS);
        setSelectedAudio(null);
        setSelectedEmbeddedSub(null);
        setMatchedDubUrl(null);
        playbackGenerationRef.current += 1;
        subtitleAutoRef.current = true;
        audioPlannedRef.current = false;
        matchedLookupRef.current = false;
        setHealth({});
        setAspectToast('');
        setBufferingReason('Buffering');
        stallClockRef.current = null;
        setWaiting(false);
      }),
      bridge.on('mpv:loadingState', (data) => {
        const next = data && typeof data === 'object' ? data as { status?: string; percentage?: number; failed?: boolean } : {};
        setLoadingState({
          status: next.status || 'Finding peers',
          percentage: Number(next.percentage) || 0,
          failed: Boolean(next.failed),
        });
      }),
      bridge.on('mpv:playbackLoaded', () => {
        setPlaybackStarted(true);
        setHudVisible(true);
        setSkipPromptRevealed(false);
        if (skipPromptTimerRef.current) window.clearTimeout(skipPromptTimerRef.current);
        skipPromptTimerRef.current = window.setTimeout(() => {
          skipPromptTimerRef.current = null;
          setSkipPromptDismissed(false);
        }, INITIAL_SKIP_PROMPT_MS);
      }),
      bridge.on('mpv:torrentHealth', (data) => {
        const next = data && typeof data === 'object' ? data as TorrentHealth : {};
        setHealth((current) => {
          const sameSource = Boolean(next.sourceId && next.sourceId === current.sourceId);
          const nextSampledAt = Number(next.sampledAt) || 0;
          const currentSampledAt = Number(current.sampledAt) || 0;
          const elapsedSeconds = (nextSampledAt - currentSampledAt) / 1000;
          const downloadedDelta = Number(next.downloadedBytes) - Number(current.downloadedBytes);
          const downloadSpeed = sameSource && elapsedSeconds > 0 && downloadedDelta >= 0
            ? downloadedDelta / elapsedSeconds
            : nextSampledAt > 0 ? 0 : current.downloadSpeed;
          return { ...current, ...next, downloadSpeed };
        });
      }),
      bridge.on('mpv:subtitleTracks', (data) => setSubtitleState(data && typeof data === 'object' ? data as SubtitleState : EMPTY_SUBTITLE_STATE)),
      bridge.on('mpv:mediaTracks', (data) => setMediaTracks(data && typeof data === 'object' ? data as MediaTracksState : EMPTY_MEDIA_TRACKS)),
    ];
    return () => {
      unsubscribe.forEach((remove) => remove());
      if (skipPromptTimerRef.current) window.clearTimeout(skipPromptTimerRef.current);
      skipPromptTimerRef.current = null;
    };
  }, [bridge]);

  useEffect(() => {
    document.documentElement.classList.toggle('is-fullscreen', isFullscreen);
  }, [isFullscreen]);

  useEffect(() => () => {
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    if (aspectToastTimerRef.current) window.clearTimeout(aspectToastTimerRef.current);
    if (dragFrameRef.current) window.cancelAnimationFrame(dragFrameRef.current);
  }, []);

  // advanced-event-handler-refs: keep the latest showHud in a ref and
  // register the global mousemove listener ONCE. Re-registering per state
  // flip (pause/menu/segments) churned the listener, and the previous
  // handler re-armed its hide timer on every single mousemove.
  const showHudRef = useRef(showHud);
  showHudRef.current = showHud;
  useEffect(() => {
    const onMouseMove = () => showHudRef.current();
    document.addEventListener('mousemove', onMouseMove);
    return () => document.removeEventListener('mousemove', onMouseMove);
  }, []);

  useEffect(() => {
    const onPointerUp = (event: PointerEvent) => {
      const button = event.target instanceof Element ? event.target.closest('button') : null;
      button?.blur();
    };
    document.addEventListener('pointerup', onPointerUp);
    return () => document.removeEventListener('pointerup', onPointerUp);
  }, []);

  useEffect(() => {
    const onKeyDown = async (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const isInteractive = Boolean(target?.closest('button, a[href], input, select, textarea, [role="slider"], [contenteditable="true"]'));
      if (isInteractive && !['Escape', ' ', 'Spacebar'].includes(event.key)) return;
      if (event.key === ' ' || event.code === 'Space' || event.key.toLowerCase() === 'k') {
        event.preventDefault();
        await togglePlay();
      } else if (event.key.toLowerCase() === 'j') {
        event.preventDefault();
        await seekRelative(-10);
      } else if (event.key.toLowerCase() === 'l') {
        event.preventDefault();
        await seekRelative(10);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        await seekRelative(event.shiftKey ? 1 : 10);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        await seekRelative(event.shiftKey ? -1 : -10);
      } else if (event.key.toLowerCase() === 'f') {
        event.preventDefault();
        await toggleFullscreen();
      } else if (event.key.toLowerCase() === 'a') {
        event.preventDefault();
        await cycleAspect();
      } else if (event.key.toLowerCase() === 'c') {
        event.preventDefault();
        setActiveMenu((current) => current === 'subtitle' ? null : 'subtitle');
      } else if (event.key.toLowerCase() === 'z') {
        event.preventDefault();
        await setSyncDelay(event.shiftKey ? 'audio' : 'subtitle', (event.shiftKey ? state.audioDelay : state.subtitleDelay) - 0.1);
      } else if (event.key.toLowerCase() === 'x') {
        event.preventDefault();
        await setSyncDelay(event.shiftKey ? 'audio' : 'subtitle', (event.shiftKey ? state.audioDelay : state.subtitleDelay) + 0.1);
      } else if (event.key === 'Escape') {
        setActiveMenu(null);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [cycleAspect, seekRelative, setSyncDelay, state.audioDelay, state.subtitleDelay, toggleFullscreen, togglePlay]);

  const audioTracks = useMemo(() => playerTracks(mediaTracks.audio), [mediaTracks.audio]);
  const subtitleTracks = useMemo(() => playerTracks(mediaTracks.subtitles), [mediaTracks.subtitles]);
  const audioNames = useMemo(() => audioDisplayNames(
    audioTracks.map((track) => track.label),
    // Anime is Japanese at heart; so is a release with a Japanese track.
    identity.kind === 'anime' || audioTracks.some((track) => trackLanguageName(track.label) === 'Japanese') ? 'ja' : undefined,
  ), [audioTracks, identity.kind]);
  const subtitleNames = useMemo(() => trackDisplayNames(subtitleTracks.map((track) => track.label)), [subtitleTracks]);
  // A subtitle's timing, once set, comes back whenever the same subtitle is
  // shown for the same video (mpv starts every subtitle at 0).
  const subtitleOffsetKeyNow = subtitleOffsetKey(identity, { url: activeSubtitleUrl, embeddedTrack: selectedEmbeddedSub });
  useEffect(() => {
    subtitleOffsetKeyRef.current = subtitleOffsetKeyNow;
    if (!playbackStarted || !subtitleOffsetKeyNow) return;
    const saved = savedSubtitleOffset(subtitleOffsetKeyNow);
    if (saved === null) return;
    setState((current) => ({ ...current, subtitleDelay: saved }));
    void invokeSafely('mpv:setSubtitleDelay', saved);
  }, [subtitleOffsetKeyNow, playbackStarted, invokeSafely]);

  const currentAudioLanguage = trackLanguageName(audioTracks.find((track) => track.id === selectedAudio)?.label);
  const embeddedDub = subtitleTrackFor(subtitleTracks, SUBTITLE_LANG, 'dub');
  const wantsMatchedDub = mediaTracks.status === 'ready' && !embeddedDub
    && currentAudioLanguage === languageNameForCode(SUBTITLE_LANG)
    && new Set(audioTracks.map((track) => trackLanguageName(track.label)).filter(Boolean)).size > 1;

  // The tracks to use without a choice for this video, as on the phone: the
  // show's remembered audio (once), then the subtitle that suits the audio
  // (the dub's own script for dub audio, else the full translation) until
  // the viewer picks one.
  useEffect(() => {
    if (!playbackStarted || mediaTracks.status !== 'ready') return;
    const plan = planTracks({
      audio: audioTracks,
      subtitles: subtitleTracks,
      show: readShowPlaybackPrefs(identity.showKey ?? null),
      subtitleLang: SUBTITLE_LANG,
      currentAudio: selectedAudio,
    });
    if (!audioPlannedRef.current) {
      audioPlannedRef.current = true;
      if (plan.audio !== null && plan.audio !== selectedAudio) {
        const generation = playbackGenerationRef.current;
        // On failure mpv keeps its own pick; carry on with the subtitles.
        void invokeSafely<{ ok: boolean }>('mpv:setAudio', plan.audio).then(() => {
          if (generation === playbackGenerationRef.current) setSelectedAudio(plan.audio);
        });
        return;
      }
    }
    if (!subtitleAutoRef.current || loadingSubtitleUrl) return;
    const subtitle = plan.subtitle;
    const trackById = (id: number | null) => subtitleTracks.find((track) => track.id === id) ?? null;
    if (subtitle.kind === 'off') {
      if (selectedEmbeddedSub !== null || activeSubtitleUrl !== null) void showEmbeddedSubtitle(null);
    } else if (subtitle.kind === 'track') {
      if (selectedEmbeddedSub !== subtitle.id || activeSubtitleUrl !== null) void showEmbeddedSubtitle(trackById(subtitle.id));
    } else if (subtitle.kind === 'matched') {
      if (matchedDubUrl) {
        if (activeSubtitleUrl !== matchedDubUrl) void loadSubtitleFile(matchedDubUrl, 'vtt');
      } else if (subtitle.fallback !== null && selectedEmbeddedSub !== subtitle.fallback && activeSubtitleUrl === null) {
        void showEmbeddedSubtitle(trackById(subtitle.fallback));
      }
    } else if (selectedEmbeddedSub === null && activeSubtitleUrl === null) {
      // mpv's own pick: the video's default-flagged subtitle, if any.
      const flagged = subtitleTracks.find((track) => track.default);
      if (flagged) void showEmbeddedSubtitle(flagged);
    }
  }, [playbackStarted, mediaTracks.status, audioTracks, subtitleTracks, selectedAudio, selectedEmbeddedSub, activeSubtitleUrl, loadingSubtitleUrl, matchedDubUrl, identity.showKey, invokeSafely, showEmbeddedSubtitle, loadSubtitleFile]);

  // The dub's own script, matched by the server to this video's audio, for
  // a dub without one of its own (asked once per video).
  useEffect(() => {
    if (!wantsMatchedDub || matchedLookupRef.current || matchedDubUrl) return;
    matchedLookupRef.current = true;
    const generation = playbackGenerationRef.current;
    void invokeSafely<{ ok: boolean; url?: string }>('subtitles:matched', SUBTITLE_LANG).then((result) => {
      if (result?.ok && result.url && generation === playbackGenerationRef.current) setMatchedDubUrl(result.url);
    });
  }, [wantsMatchedDub, matchedDubUrl, invokeSafely]);

  // Subtitles sit just above the seek bar while the controls show and near
  // the bottom otherwise; the skip button moves the same way.
  useEffect(() => {
    const place = () => {
      const panel = bottomPanelRef.current;
      const height = window.innerHeight || 1;
      const rect = panel?.getBoundingClientRect();
      const lifted = hudVisible && rect && rect.height > 0;
      document.documentElement.style.setProperty('--skip-lift', lifted ? `${Math.round(rect.height + 12)}px` : '0px');
      if (!playbackStarted) return;
      const marginY = lifted ? Math.round(((height - rect.top) + 12) / height * 720) : 22;
      void invokeSafely('mpv:subtitleLayout', { size: subtitleSize, marginY });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [hudVisible, subtitleSize, playbackStarted, isFullscreen, invokeSafely]);

  // Waiting for video (buffering, or playing with the clock standing still):
  // a spinner in the middle, so it never looks paused or stuck.
  const stallClockRef = useRef<StallClock | null>(null);
  const [waiting, setWaiting] = useState(false);

  useEffect(() => {
    let active = true;
    let timer = 0;
    const poll = async () => {
      const result = await invokeSafely<{ ok: boolean; state?: Partial<PlayerState> }>('mpv:state');
      if (active && result?.ok && result.state) {
        setState((current) => ({ ...current, ...result.state }));
        if (result.state.buffering) setBufferingReason('Buffering');
        const stall = trackStall(stallClockRef.current, result.state, performance.now());
        stallClockRef.current = stall.clock;
        setWaiting(stall.waiting);
      }
      if (active) timer = window.setTimeout(() => void poll(), POLL_INTERVAL_MS);
    };
    timer = window.setTimeout(() => void poll(), POLL_INTERVAL_MS);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [invokeSafely]);

  const seekToPointer = (clientX: number, element: HTMLElement | null) => {
    if (!element || state.duration <= 0) return;
    const rect = element.getBoundingClientRect();
    seekAbsolute((clamp((clientX - rect.left) / rect.width, 0, 1)) * state.duration);
  };

  const volumeToPointer = (clientX: number, element: HTMLElement | null) => {
    if (!element) return;
    const rect = element.getBoundingClientRect();
    setVolume(clamp((clientX - rect.left) / rect.width, 0, 1));
  };

  const handleTimelineKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    const step = event.shiftKey ? 1 : 10;
    if (event.key === 'Home') {
      event.preventDefault();
      void seekAbsolute(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      void seekAbsolute(state.duration);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      event.preventDefault();
      void seekRelative(-step);
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault();
      void seekRelative(step);
    }
  };

  const handleVolumeKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    const step = event.shiftKey ? 0.01 : 0.05;
    if (event.key === 'Home') {
      event.preventDefault();
      void setVolume(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      void setVolume(1);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      event.preventDefault();
      void setVolume(effectiveVolume - step);
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault();
      void setVolume(effectiveVolume + step);
    }
  };

  const skipAction = activeSkipSegment
    ? skipActionAt([activeSkipSegment], Number(state.time) || 0, Number(state.duration) || 0, Boolean(identity.hasNextEpisode))
    : null;
  const progressPercentage = state.duration > 0 ? clamp((state.time / state.duration) * 100, 0, 100) : 0;
  const effectiveVolume = state.mute ? 0 : clamp(state.volume, 0, 1);
  const loadingStatus = loadingState.failed
    ? loadingState.status
    : ({ connecting: 'Finding peers', downloading: 'Downloading from peers', buffering: 'Buffering video', ready: 'Starting video' }[loadingState.status] || loadingState.status);

  return (
    <>
      <div className="click-catcher" id="clickCatcher" onMouseMove={showHud} onClick={togglePlay} onDoubleClick={toggleFullscreen} />
      <div className={`aspect-toast${aspectToast ? ' visible' : ''}`} id="aspectToast" role="status" aria-live="polite">{aspectToast}</div>
      <div className={`buffering-indicator${waiting && playbackStarted ? ' visible' : ''}`} id="bufferingToast" role="status" aria-live="polite">
        <span className="buffering-spinner" aria-hidden="true" />
        <span className="buffering-label">{waiting && playbackStarted ? bufferingReason : ''}</span>
      </div>
      <LoadingOverlay
        identity={identity}
        failed={loadingState.failed}
        percentage={loadingState.percentage}
        playbackStarted={playbackStarted}
        status={loadingStatus}
        onClose={stopPlayback}
        onDragStart={beginWindowDrag}
        onDragMove={moveWindowDrag}
        onDragEnd={endWindowDrag}
      />
      <div className={`hud${hudVisible ? '' : ' hidden'}`} id="hud" onMouseMove={showHud}>
        <div className="top-bar">
          <div className="now-playing">
            <button className="icon-btn back-to-title tooltip" id="closeBtn" data-tooltip="Back to title" aria-label="Stop playback and return to title" onClick={stopPlayback}><ArrowLeft aria-hidden="true" /></button>
            <div className="now-playing-copy">
              <div className="title-line">
                <div className="title" id="titleText">{identity.title || 'TorWatch'}</div>
                <div className="episode-code" id="episodeCode" hidden={!episodeCode} aria-label={episodeLabel}>{episodeCode}</div>
              </div>
            </div>
          </div>
          <div
            className="window-drag-surface"
            id="windowDragSurface"
            title="Drag player window"
            aria-hidden="true"
            onPointerDown={beginWindowDrag}
            onPointerMove={moveWindowDrag}
            onPointerUp={endWindowDrag}
            onPointerCancel={endWindowDrag}
            onLostPointerCapture={endWindowDrag}
          >
            <span className="window-drag-grip" />
          </div>
        </div>

        <div className="bottom-panel" ref={bottomPanelRef}>
          <div
            className="timeline-wrap"
            id="progressBar"
            role="slider"
            aria-label="Seek"
            aria-valuemin={0}
            aria-valuemax={Math.max(0, Math.round(state.duration))}
            aria-valuenow={Math.max(0, Math.round(state.time))}
            aria-valuetext={`${formatTime(state.time)} of ${formatTime(state.duration)}`}
            tabIndex={0}
            onKeyDown={handleTimelineKeyDown}
            onMouseDown={(event) => seekToPointer(event.clientX, event.currentTarget)}
          >
            <div className="timeline">
              <div className="timeline-fill" id="progressFill" style={{ width: `${progressPercentage}%` }} />
              <div className="timeline-thumb" id="timelineThumb" style={{ left: `${progressPercentage}%` }} />
            </div>
          </div>
          <div className="control-row">
            <button className="icon-btn primary tooltip" id="playBtn" data-tooltip="Play / pause - Space or K" aria-label="Play or pause (Space or K)" onClick={togglePlay}>{state.paused ? <Play aria-hidden="true" fill="currentColor" /> : <Pause aria-hidden="true" fill="currentColor" />}</button>
            <button className="icon-btn tooltip" id="backBtn" data-tooltip="Back 10 seconds - J" aria-label="Seek backward 10 seconds (J)" onClick={() => seekRelative(-10)}><RotateCcw aria-hidden="true" /></button>
            <button className="icon-btn tooltip" id="forwardBtn" data-tooltip="Forward 10 seconds - L" aria-label="Seek forward 10 seconds (L)" onClick={() => seekRelative(10)}><RotateCw aria-hidden="true" /></button>
            <div className="volume-control">
              <button className="icon-btn tooltip" id="muteBtn" data-tooltip={state.mute || effectiveVolume === 0 ? 'Unmute' : 'Mute'} aria-label={state.mute || effectiveVolume === 0 ? 'Unmute' : 'Mute'} onClick={toggleMute}>{state.mute || effectiveVolume === 0 ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}</button>
              <div
                className="volume-slider"
                id="volumeSlider"
                role="slider"
                tabIndex={0}
                aria-label="Volume"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(effectiveVolume * 100)}
                aria-valuetext={`${Math.round(effectiveVolume * 100)} percent`}
                onKeyDown={handleVolumeKeyDown}
                onMouseDown={(event) => volumeToPointer(event.clientX, event.currentTarget)}
              >
                <div className="volume-track"><div className="volume-fill" id="volumeFill" style={{ width: `${effectiveVolume * 100}%` }} /></div>
              </div>
            </div>
            <div className="time" id="timeDisplay">{formatTime(state.time)} <span>/</span> {formatTime(state.duration)}</div>
            <div className="control-spacer" />
            <div className="track-menu-wrap">
              <button className="icon-btn tooltip" id="healthBtn" data-tooltip="Torrent health" aria-label="Show torrent health" aria-expanded={activeMenu === 'health'} aria-controls="healthMenu" data-health="connecting" onClick={(event) => { event.stopPropagation(); setActiveMenu(activeMenu === 'health' ? null : 'health'); }}><Activity aria-hidden="true" /></button>
              {activeMenu === 'health' ? <TorrentHealthMenu health={health} /> : null}
            </div>
            <div className="track-menu-wrap">
              <button className="icon-btn tooltip" id="subtitleBtn" data-tooltip="Audio & subtitles - C" aria-label="Choose audio and subtitles (C)" aria-expanded={activeMenu === 'subtitle'} aria-controls="subtitleMenu" onClick={(event) => { event.stopPropagation(); setActiveMenu(activeMenu === 'subtitle' ? null : 'subtitle'); }}><Captions aria-hidden="true" /></button>
              {activeMenu === 'subtitle' ? (
                <SubtitleMenu
                  audio={{ tracks: audioTracks, names: audioNames, selected: selectedAudio, onChoose: (track) => void chooseAudio(track) }}
                  embedded={{
                    tracks: subtitleTracks,
                    names: subtitleNames,
                    selected: selectedEmbeddedSub,
                    loading: mediaTracks.status === 'loading',
                    onChoose: (track) => void chooseEmbeddedSubtitle(track),
                  }}
                  matchedDub={matchedDubUrl && !embeddedDub ? {
                    name: `${languageNameForCode(SUBTITLE_LANG) || 'English'} (Dub)`,
                    url: matchedDubUrl,
                    onChoose: () => void chooseMatchedDub(),
                  } : null}
                  activeSubtitleUrl={activeSubtitleUrl}
                  loadingSubtitleUrl={loadingSubtitleUrl}
                  state={subtitleState}
                  onChoose={chooseSubtitle}
                  onDisable={disableSubtitles}
                  onConfigure={configureOpenSubtitles}
                  onOpenGuide={openOpenSubtitlesGuide}
                  onTextSize={changeSubtitleSize}
                  language={onlineLanguage}
                  onLanguage={(code) => {
                    setOnlineLanguage(code);
                    try {
                      window.localStorage.setItem(ONLINE_LANGUAGE_KEY, code);
                    } catch {
                      // Unsaved: English again next video.
                    }
                    void invokeSafely('mpv:subtitleLanguage', code);
                  }}
                />
              ) : null}
            </div>
            <div className="track-menu-wrap">
              <button className="icon-btn tooltip" id="syncBtn" data-tooltip="Playback sync - Z / X" aria-label="Adjust audio and subtitle timing" aria-expanded={activeMenu === 'sync'} aria-controls="syncMenu" onClick={(event) => { event.stopPropagation(); setActiveMenu(activeMenu === 'sync' ? null : 'sync'); }}><SlidersHorizontal aria-hidden="true" /></button>
              {activeMenu === 'sync' ? <SyncMenu audioDelay={state.audioDelay} subtitleDelay={state.subtitleDelay} onChange={setSyncDelay} /> : null}
            </div>
            <button className="icon-btn tooltip" id="fullscreenBtn" data-tooltip={isFullscreen ? 'Exit full screen - F' : 'Full screen - F'} aria-label="Toggle full screen (F)" onClick={toggleFullscreen}>{isFullscreen ? <Minimize aria-hidden="true" /> : <Maximize aria-hidden="true" />}</button>
          </div>
        </div>
      </div>
      <button
        className={`segment-skip${skipAction ? ' visible' : ''}`}
        id="segmentSkipBtn"
        type="button"
        aria-label={skipAction?.label || 'Skip intro'}
        aria-hidden={skipAction ? 'false' : 'true'}
        tabIndex={skipAction ? 0 : -1}
        disabled={!skipAction || skipSeekInFlight}
        onClick={async () => {
          if (!skipAction) return;
          setSkipSeekInFlight(true);
          if (skipAction.finish) await invokeSafely('mpv:finishEpisode');
          else await seekAbsolute(skipAction.target);
          setSkipPromptDismissed(true);
          setSkipSeekInFlight(false);
        }}
      >
        <span id="segmentSkipLabel">{skipAction?.label || 'Skip intro'}</span>
      </button>
    </>
  );
}

import EffectContext from "./effect.context.ts";
import {IProvider} from "../vite-env";
import {useEffect, useRef} from "react";
import {TIMER_TYPE_ENUM} from "../timer/time.types.ts";
import {INITIAL_SECOND_VALUE, TICK_MILLISECONDS} from "../time/time.constants.ts";
import {remainingSeconds} from "../time/time.helper.ts";
import useTime from "../time/useTime.ts";
import useTimer from "../timer/useTimer.ts";
import {eventLog, sessionTracker} from "../db/sessionTracker.ts";
import {STOPWATCH_MAX_MS} from "../db/sessions.ts";
import {stopwatchElapsed} from "../stopwatch/display.ts";

const EffectProvider = ({children}: IProvider) => {
    const {time, setTime} = useTime()
    const {timer, setTimer, mode, setMode, setKind, setTag} = useTimer()
    // Exact ms left (timer) or elapsed (stopwatch) when paused, so pause/resume never loses or
    // gains the sub-second part.
    const remainingMsRef = useRef<number | null>(null)

    // Pick up a session left open by a reload or a closed tab (one that ran out is finished in the db).
    useEffect(() => {
        sessionTracker.restore().then((s) => {
            if (!s) return
            setKind(s.kind)
            setTag(s.tag ?? "")
            setMode(s.mode)
            if (s.mode === "stopwatch") {
                const elapsed = stopwatchElapsed({
                    focusedMs: s.focused_ms,
                    segmentStartedAt: s.status === "running" ? s.segment_started_at : null,
                    now: Date.now(),
                })
                remainingMsRef.current = elapsed
                setTime(Math.floor(elapsed / 1000))
            } else {
                const left = s.ends_at === null ? s.remaining_ms ?? 0 : Math.max(0, s.ends_at - Date.now())
                remainingMsRef.current = left
                setTime(Math.ceil(left / 1000))
            }
            setTimer(s.status === "running" ? TIMER_TYPE_ENUM.PLAY : TIMER_TYPE_ENUM.PAUSE)
        })
    }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once on mount

    // Declared before the time effect: when a preset is picked mid-run, this captures the old
    // remainder first and the time effect below then discards it.
    useEffect(() => {
        if (timer === TIMER_TYPE_ENUM.PLAY && mode === "stopwatch") {
            // Count up from wall-clock segments: banked elapsed plus time since this segment began.
            const banked = remainingMsRef.current ?? time * 1000
            const segmentStartedAt = Date.now()
            remainingMsRef.current = null
            const elapsed = () => stopwatchElapsed({focusedMs: banked, segmentStartedAt, now: Date.now()})
            const tick = () => {
                const ms = elapsed()
                if (ms >= STOPWATCH_MAX_MS) {
                    eventLog.log("stopwatch.stop", "timer", undefined, sessionTracker.sessionId())
                    sessionTracker.stop()
                    setTimer(TIMER_TYPE_ENUM.STOP)
                    return
                }
                setTime(Math.floor(ms / 1000))
            }
            const interval = setInterval(tick, TICK_MILLISECONDS)
            document.addEventListener("visibilitychange", tick)
            return () => {
                remainingMsRef.current = elapsed()
                clearInterval(interval)
                document.removeEventListener("visibilitychange", tick)
            }
        } else if (timer === TIMER_TYPE_ENUM.PLAY) {
            const endsAt = Date.now() + (remainingMsRef.current ?? time * 1000)
            remainingMsRef.current = null
            const tick = () => {
                const left = remainingSeconds(endsAt, Date.now())
                // Record the real end time, not when a throttled background tick noticed it.
                if (left === 0 && sessionTracker.hasOpenSession()) { // once, even if a late tick lands at 0 again
                    sessionTracker.finish(endsAt)
                    eventLog.log("timer.finish", "timer")
                }
                setTime(left)
            }
            const interval = setInterval(tick, TICK_MILLISECONDS)
            // Background tabs throttle intervals; correct the display the moment the tab is visible again.
            document.addEventListener("visibilitychange", tick)
            return () => {
                remainingMsRef.current = Math.max(0, endsAt - Date.now())
                clearInterval(interval)
                document.removeEventListener("visibilitychange", tick)
            }
        } else if (timer === TIMER_TYPE_ENUM.STOP) {
            setTime(INITIAL_SECOND_VALUE)
        }
    }, [timer]); // eslint-disable-line react-hooks/exhaustive-deps -- runs on timer transitions only; time is read once at start

    useEffect(() => {
        // A stopwatch starts at 0; only a countdown ends there.
        if (time === 0 && mode === "timer") {
            setTimer(TIMER_TYPE_ENUM.STOP)
        }
        // Any time change while not running is a new preset or a stop: forget the paused remainder.
        if (timer !== TIMER_TYPE_ENUM.PLAY) {
            remainingMsRef.current = null
        }
    }, [time]); // eslint-disable-line react-hooks/exhaustive-deps -- reacts to time only

    return (
        <EffectContext.Provider value={null}>
            {children}
        </EffectContext.Provider>
    )
}

export default EffectProvider

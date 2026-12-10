import useTime from "./time/useTime.ts";
import useTimer from "./timer/useTimer.ts";
import {formatStopwatch} from "./stopwatch/display.ts";
import {multiplierMinutes, multiplierSeconds} from "./time/time.helper.ts";
import Header from "./header/Header.tsx";
import Dashboard from "./dashboard/Dashboard.tsx";
import {Route, Routes} from "react-router";


function Num({value}: { value: number }) {
    return (
        <div className="flex justify-center w-[70px] sm:w-[120px] md:w-[180px] xl:w-[350px] rounded-xl items-center text-[#E1E1E6]">{value}</div>
    )
}

function Timer() {
    const {time} = useTime()
    const {mode} = useTimer()
    // Stopwatch: "MM:SS", or "HH:MM h" past an hour; the timer keeps its MM:SS countdown.
    const text = mode === "stopwatch" ? formatStopwatch(time * 1000) : null
    const digits = text
        ? [0, 1, 3, 4].map((i) => Number(text[i]))
        : [Math.floor(multiplierMinutes(time) / 10), multiplierMinutes(time) % 10,
            Math.floor(multiplierSeconds(time) / 10), multiplierSeconds(time) % 10]
    return (
        <>
          <div className="timer-container">
                    <div className="flex gap-5">
                        <Num value={digits[0]}/>
                        <Num value={digits[1]}/>
                    </div>
                    <div className="flex gap-5">
                        <Num value={digits[2]}/>
                        <Num value={digits[3]}/>
                    </div>
                    {text?.endsWith(" h") && <span className="hour-marker" aria-label="hours and minutes">h</span>}
                </div>
                <div className="black-line"></div>
        </>
    )
}


// Providers sit above the routes (AppProvider), so a running countdown keeps going on /dashboard.
function App() {
    return (
        <Routes>
            <Route path="/" element={
                <div className="app-container">
                    <Header/>
                    <div className="content">
                        <Timer/>
                    </div>
                </div>
            }/>
            <Route path="/dashboard" element={<Dashboard/>}/>
        </Routes>
    )
}

export default App

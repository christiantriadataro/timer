import {StrictMode} from 'react'
import {createRoot} from 'react-dom/client'
import {BrowserRouter} from "react-router";
import './index.css'
import AppProvider from "./components/AppProvider.tsx";
import {RequireLogin} from "./auth/Login.tsx";


createRoot(document.getElementById('root')!).render(
    <StrictMode>
        <BrowserRouter>
            <RequireLogin>
                <AppProvider/>
            </RequireLogin>
        </BrowserRouter>
    </StrictMode>,
)

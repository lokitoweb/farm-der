import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AppProvider, mostrarCarga } from '@/core/app-state';
import { App } from '@/App';
import { Legal } from '@/modules/auth/Legal';

import './styles/fonts.css';
import '@dermofarm/tokens/tokens.css';
import './styles/app.css';
import { leerConfigPublica } from '@/core/api';
import { ConfirmarHost } from '@/ui/Confirmar';
import { activarTecladoEscritorio } from '@/ui/teclado';
import { activarFichas } from '@/ui/fichas';

// Los colores de la marca (Configuración → Marca) se aplican desde el arranque, en todas las pantallas.
void leerConfigPublica().catch(() => {});
activarTecladoEscritorio();
activarFichas();

// Las páginas públicas no esperan sesión ni datos.
if (location.pathname === '/privacidad' || location.pathname === '/terminos') mostrarCarga(false);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* Privacidad y términos son públicos: se muestran sin iniciar sesión. */}
    {location.pathname === '/privacidad' || location.pathname === '/terminos'
      ? <Legal doc={location.pathname.slice(1) as 'privacidad' | 'terminos'} />
      : <BrowserRouter>
          <AppProvider>
            <App />
            <ConfirmarHost />
          </AppProvider>
        </BrowserRouter>}
  </StrictMode>,
);

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { AgentScreen } from './glass/AgentScreen';
import './index.css';

// /?screen=agent: the panel for the agent's monitor (docs/agent-screen-brief.md); everything else is the studio.
const agentScreen = new URLSearchParams(window.location.search).get('screen') === 'agent';

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    {agentScreen ? <AgentScreen /> : <App />}
  </StrictMode>,
);

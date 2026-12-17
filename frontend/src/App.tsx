import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { CreateIncidentPage } from './pages/CreateIncidentPage';
import { IncidentPage } from './pages/IncidentPage';
import { JoinIncidentPage } from './pages/JoinIncidentPage';
import { OperatorPage } from './pages/OperatorPage';

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<OperatorPage />} />
        <Route path="/incidents/new" element={<CreateIncidentPage />} />
        <Route path="/i/:incidentId/join" element={<JoinIncidentPage />} />
        <Route path="/i/:incidentId" element={<IncidentPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

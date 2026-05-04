import React from 'react';
import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';
import Studio from './pages/Studio';

import { FabetsThemeProvider } from './theme/FabetsThemeProvider';

export default function App() {
  return (
    <FabetsThemeProvider>
      <Router basename="/expo-configurator">
        <Routes>
          <Route path="/" element={<Studio />} />
          <Route path="/studio" element={<Studio />} />
        </Routes>
      </Router>
    </FabetsThemeProvider>
  );
}
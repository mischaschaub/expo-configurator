import React from 'react';
import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';
import Studio from './pages/Studio';

export default function App() {
  return (
    <Router basename="/expo-configurator">
      <Routes>
        <Route path="/" element={<Studio />} />
        <Route path="/studio" element={<Studio />} />
      </Routes>
    </Router>
  );
}
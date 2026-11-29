import { BrowserRouter as Router, Routes, Route, Link, useLocation } from 'react-router-dom'
import Timeline from './components/Timeline'
import Bounty from './components/Bounty'
import DailyProblems from './components/DailyProblems'
import Gym from './components/Gym'
import GymWorkspace from './components/GymWorkspace'
import Profile from './components/Profile'
import ProblemWorkspace from './components/ProblemWorkspace'
import './App.css'

function Navigation() {
  const location = useLocation();
  
  return (
    <nav className="app-nav">
      <div className="app-nav-content">
        <div className="app-logo">HDD</div>
        <div className="app-nav-links">
          <Link 
            to="/" 
            className={`nav-link ${location.pathname === '/' ? 'active' : ''}`}
          >
            <span>Timeline</span>
          </Link>
          <Link 
            to="/bounty" 
            className={`nav-link ${location.pathname === '/bounty' ? 'active' : ''}`}
          >
            <span>Bounty</span>
          </Link>
          <Link
            to="/daily"
            className={`nav-link ${location.pathname === '/daily' ? 'active' : ''}`}
          >
            <span>Daily</span>
          </Link>
          <Link
            to="/gym"
            className={`nav-link ${location.pathname.startsWith('/gym') ? 'active' : ''}`}
          >
            <span>Gym</span>
          </Link>
          <Link
            to="/profile"
            className={`nav-link ${location.pathname === '/profile' ? 'active' : ''}`}
          >
            <span>Profile</span>
          </Link>
        </div>
      </div>
    </nav>
  );
}

function App() {
  return (
    <Router>
      <div className="app">
        <Navigation />
        <Routes>
          <Route path="/" element={<Timeline />} />
          <Route path="/bounty" element={<Bounty />} />
          <Route path="/daily" element={<DailyProblems />} />
          <Route path="/gym" element={<Gym />} />
          <Route path="/gym/:gymId" element={<GymWorkspace />} />
          <Route path="/problem/:contestId/:index" element={<ProblemWorkspace />} />
          <Route path="/profile" element={<Profile />} />
        </Routes>
      </div>
    </Router>
  )
}

export default App

import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth';
import { Layout } from './Layout';
import { Login } from '../pages/Login';
import { NoToken, WaitingForToken } from '../pages/AuthScreens';
import { Dashboard } from '../pages/Dashboard';
import { GroupsSection } from '../pages/groups/Groups';
import { InstancesSection } from '../pages/instances/Instances';
import { LaunchTemplatesSection } from '../pages/launch/LaunchTemplates';
import { Profiles } from '../pages/profiles/Profiles';
import { ServiceInfo } from '../pages/ServiceInfo';
import { Targets } from '../pages/targets/Targets';

export function App() {
  const { state } = useAuth();
  if (state.status === 'waiting') return <WaitingForToken />;
  if (state.status === 'error') return <NoToken />;
  if (state.status === 'login') return <Login />;
  return (
    <Layout>
      <Routes>
        <Route path="/" element={<Navigate to="/dashboard" replace />} />
        <Route path="/dashboard" element={<Dashboard />} />
        <Route path="/groups/*" element={<GroupsSection />} />
        <Route path="/instances/*" element={<InstancesSection />} />
        <Route path="/launch-templates/*" element={<LaunchTemplatesSection />} />
        <Route path="/cluster-profiles" element={<Profiles />} />
        <Route path="/notification-targets" element={<Targets />} />
        <Route path="/service" element={<ServiceInfo />} />
        <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Routes>
    </Layout>
  );
}

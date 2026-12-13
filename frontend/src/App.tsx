import { ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider, useAuth } from "./auth";
import { DashboardLayout } from "./components/DashboardLayout";
import { LoginPage } from "./pages/LoginPage";
import { LedgerPage } from "./pages/LedgerPage";
import { SettingsPage } from "./pages/SettingsPage";
import { IncomePage } from "./pages/IncomePage";
import { AssetsPage } from "./pages/AssetsPage";
import { ReportsPage } from "./pages/ReportsPage";

function PrivateRoutes() {
  const { user, loading } = useAuth();
  if (loading) {
    return null;
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }

  return (
    <DashboardLayout>
      <Routes>
        <Route path="/" element={<Navigate to="/ledger" replace />} />
        <Route path="/ledger" element={<LedgerPage />} />
        <Route path="/income" element={<IncomePage />} />
        <Route path="/assets" element={<AssetsPage />} />
        <Route path="/reports" element={<ReportsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/types" element={<Navigate replace to="/settings?tab=types" />} />
        <Route path="/users" element={<Navigate replace to="/settings?tab=users" />} />
        <Route path="*" element={<Navigate to="/ledger" replace />} />
      </Routes>
    </DashboardLayout>
  );
}

export function App() {
  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        token: {
          colorPrimary: "#186f65",
          borderRadius: 14,
          fontFamily: "'Segoe UI', 'PingFang SC', sans-serif"
        }
      }}
    >
      <BrowserRouter>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/*" element={<PrivateRoutes />} />
          </Routes>
        </AuthProvider>
      </BrowserRouter>
    </ConfigProvider>
  );
}

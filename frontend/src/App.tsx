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
          colorPrimary: "#2963b1",
          colorPrimaryHover: "#205295",
          colorLink: "#2963b1",
          colorText: "#203047",
          colorTextSecondary: "#52657d",
          colorBgLayout: "#f7faff",
          colorBorder: "#cbd8e8",
          borderRadius: 14,
          fontFamily: "'Segoe UI', 'PingFang SC', sans-serif"
        },
        components: {
          Menu: { itemSelectedBg: "#eaf3ff", itemSelectedColor: "#2963b1", itemHoverBg: "#f7faff" },
          Layout: { headerBg: "#e3efff", siderBg: "#e3efff" },
          Table: { headerBg: "#f7faff", rowHoverBg: "#eaf3ff" }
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

import { Tabs } from "antd";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "../auth";
import { TypePage } from "./TypePage";
import { UserPage } from "./UserPage";

export function SettingsPage() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const items = [
    { key: "types", label: "记账类型", children: <TypePage /> },
    { key: "income-types", label: "收入类型", children: <TypePage endpoint="/finance/directory/income-type" title="收入类型" /> },
    { key: "banks", label: "银行管理", children: <TypePage endpoint="/finance/directory/bank" title="银行管理" /> },
    ...(user?.role === "SUPER_ADMIN" ? [{ key: "users", label: "用户管理", children: <UserPage /> }] : [])
  ];
  const tab = params.get("tab");
  return <Tabs items={items} activeKey={items.find(item => item.key === tab)?.key ?? "types"}
    onChange={key => setParams({ tab: key })} />;
}

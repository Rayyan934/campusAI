import ChatUI from "@/app/components/ChatUI";

export default function PrincipalDashboard() {
  return <ChatUI links={[{ label: "📄 Documents", href: "/dashboard/documents" }]} label="Principal" placeholder="Ask me to draft circulars, speeches, or notices." />;
}

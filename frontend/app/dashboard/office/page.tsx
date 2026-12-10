import ChatUI from "@/app/components/ChatUI";

export default function OfficeDashboard() {
  return <ChatUI links={[{ label: "📄 Documents", href: "/dashboard/documents" }]} label="Office Staff" placeholder="Ask me to draft certificates, fee reminders, or notices." />;
}

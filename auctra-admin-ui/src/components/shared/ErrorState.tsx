import { CircleAlert } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

type ErrorStateProps = {
  title?: string;
  message: string;
  requestId?: string | null;
};

/** Page-level error that reuses the same Alert chrome as sign-in. */
export function ErrorState({
  title = "Something went wrong",
  message,
  requestId,
}: ErrorStateProps) {
  return (
    <Alert
      variant="destructive"
      className="border-danger-border bg-danger-surface text-danger"
    >
      <CircleAlert />
      <AlertTitle className="font-semibold">{title}</AlertTitle>
      <AlertDescription className="text-danger">
        {message}
        {requestId ? ` Request ${requestId}.` : null}
      </AlertDescription>
    </Alert>
  );
}

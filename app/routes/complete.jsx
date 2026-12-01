import { action as studentPassAction, loader } from "./student-pass.$operation.jsx";

export { loader };

export function action({ request }) {
  return studentPassAction({ request, params: { operation: "complete" } });
}

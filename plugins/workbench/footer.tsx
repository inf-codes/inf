import {
  createContext,
  type ReactNode,
  type RefCallback,
  useContext,
  useState,
} from "react";

// The terminal outlives individual chats and drafts. Only its collapsed
// trigger moves into the active composer's footer.
const Register = createContext<RefCallback<HTMLDivElement> | null>(null);
const Target = createContext<HTMLDivElement | null>(null);

export function FooterHost({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  return (
    <Register value={setTarget}>
      <Target value={target}>{children}</Target>
    </Register>
  );
}

export function FooterOutlet() {
  const register = useContext(Register);
  return register ? (
    <div ref={register} className="ml-auto shrink-0 empty:hidden" />
  ) : null;
}

export function useFooterTarget() {
  return useContext(Target);
}

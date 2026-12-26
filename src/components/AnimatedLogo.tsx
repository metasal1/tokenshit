export default function AnimatedLogo({ size = "hero" }: { size?: "hero" | "nav" }) {
  const isHero = size === "hero";
  const sizeClass = isHero
    ? "text-5xl sm:text-6xl md:text-8xl"
    : "text-[1.35rem] min-[380px]:text-2xl";

  return (
    <span className={`${sizeClass} whitespace-nowrap font-monoton`} suppressHydrationWarning>
      <span className="neon-text">TOKEN</span>
      <span className="neon-dollar" suppressHydrationWarning>
        $
      </span>
      <span className="neon-text">HIT</span>
    </span>
  );
}

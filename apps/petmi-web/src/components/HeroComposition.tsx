export function HeroComposition() {
  return (
    <div className="pm-hero-compose" aria-hidden="true">
      <div className="pm-hero-compose__glow" />
      <div className="pm-hero-compose__orbit pm-orbit-spin-slow">
        <span className="pm-hero-compose__dot pm-hero-compose__dot--a" />
        <span className="pm-hero-compose__dot pm-hero-compose__dot--b" />
        <span className="pm-hero-compose__dot pm-hero-compose__dot--c" />
      </div>

      <div className="pm-hero-compose__shot">
        <img
          src="/media/hub-agenda.jpg"
          alt=""
          width={1024}
          height={515}
          decoding="async"
          fetchPriority="high"
        />
      </div>

      <div className="pm-hero-compose__photo">
        <img
          src="/media/hero-editorial.jpg"
          alt=""
          width={640}
          height={800}
          decoding="async"
        />
      </div>

      <div className="pm-hero-compose__mark">
        <img src="/brand/petmi-mark.svg" alt="" width={72} height={72} />
      </div>

      <div className="pm-hero-compose__chip pm-hero-compose__chip--hub">
        <img src="/brand/petmi-hub.svg" alt="" width={88} height={20} />
      </div>
      <div className="pm-hero-compose__chip pm-hero-compose__chip--match">
        <img src="/brand/petmi-match-mark.png" alt="" width={22} height={22} />
        <span>Match</span>
      </div>
      <div className="pm-hero-compose__chip pm-hero-compose__chip--shift">
        <img src="/brand/petmi-shift-mark.svg" alt="" width={22} height={22} />
        <span>Shift</span>
      </div>
    </div>
  );
}

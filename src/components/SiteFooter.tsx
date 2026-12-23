/** This site has no link: it is listed as the one you are on. */
const PROJECTS: { href?: string; label: string }[] = [
  { href: "https://reeltalk.nhihadhassan.ca", label: "Reel Talk, film diary" },
  { href: "https://geomaster.nhihadhassan.ca", label: "GeoMaster, geography game" },
  { href: "https://bhalo.nhihadhassan.ca", label: "Bhalo, language lessons" },
  { href: "https://encore.nhihadhassan.ca", label: "Encore, concert journal" },
  { label: "FairShare, shared expenses" },
  { href: "https://budgetbuddy.nhihadhassan.ca", label: "BudgetBuddy, spending tracker" },
];

/** Credits the maker and lists every project. */
export function SiteFooter() {
  return (
    <footer className="site-footer">
      <a className="site-footer-maker" href="https://www.nhihadhassan.ca">Made by Nhihad Hassan, Toronto photographer</a>
      <div className="site-footer-projects">
        <p id="projects">Projects</p>
        <ul aria-labelledby="projects">
          {PROJECTS.map(({ href, label }) => (
            <li key={label}>{href ? <a href={href}>{label}</a> : <span aria-current="true">{label}</span>}</li>
          ))}
        </ul>
      </div>
    </footer>
  );
}

/** Credits the maker. The project list is only for the plain sign-in screen. */
export function SiteFooter({ projects = false }: { projects?: boolean }) {
  return (
    <footer className="site-footer">
      <a className="site-footer-maker" href="https://www.nhihadhassan.ca">Made by Nhihad Hassan, Toronto photographer</a>
      {projects && (
        <div className="site-footer-projects">
          <p id="more-projects">More projects</p>
          <ul aria-labelledby="more-projects">
            <li><a href="https://reeltalk.nhihadhassan.ca">Reel Talk, film diary</a></li>
            <li><a href="https://geomaster.nhihadhassan.ca">GeoMaster, geography game</a></li>
            <li><a href="https://bhalo.nhihadhassan.ca">Bhalo, language lessons</a></li>
          </ul>
        </div>
      )}
    </footer>
  );
}

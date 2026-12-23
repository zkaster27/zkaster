// Scalable lettering keeps the two weights and the spacing identical at any size.
export function Brand() {
  return (
    <span className="blindside-logo" role="img" aria-label="blindside">
      <img src="/blindside.svg" width="544" height="532" alt="" />
      <svg viewBox="0 0 2126 338" fillRule="evenodd" aria-hidden="true">
        <g fill="#9b9086">
          <path d="M3 16H39V131H47Q69 102 111 102C166 102 195 149 195 218S161 334 108 334Q67 334 46 305H39V328H3ZM39 218C39 270 61 300 99 300S158 271 158 218S136 135 99 135S39 166 39 218Z" />
          <path d="M253 16H355V295H424V328H253V295H320V50H253Z" />
          <circle cx="581" cy="46" r="28" />
          <path d="M499 109H602V295H669V328H499V295H566V142H499Z" />
          <path d="M728 109H764V126H774Q796 102 831 102C881 102 904 134 904 185V328H868V193C868 153 851 136 819 136Q764 136 764 199V328H728Z" />
          <path d="M1143 16H1107V131H1098Q1076 102 1036 102C981 102 950 149 950 218S984 334 1037 334Q1077 334 1098 305H1107V328H1143ZM1107 218C1107 270 1085 300 1047 300S986 271 986 218S1009 135 1047 135S1107 166 1107 218Z" />
        </g>
        <g fill="#f6efe7">
          <path d="M1402 176H1340C1336 156 1321 149 1295 149C1273 149 1260 155 1260 166C1260 178 1271 183 1295 185L1327 188C1379 193 1397 216 1397 256C1397 306 1360 336 1298 336C1239 336 1201 309 1196 258H1260Q1265 281 1299 281C1320 281 1333 277 1333 263C1333 253 1327 248 1305 246L1267 242C1220 237 1197 216 1197 176C1197 124 1238 93 1295 93S1398 116 1402 176Z" />
          <rect x="1506" y="1" width="80" height="75" rx="35" />
          <path d="M1450 101H1582V270H1649V328H1450V270H1516V159H1450Z" />
          <path d="M1879 16V328H1813V307H1803Q1785 336 1745 336C1690 336 1659 287 1659 216C1659 147 1692 94 1745 94Q1785 94 1799 122H1813V16ZM1816 216C1816 177 1800 154 1770 154S1724 177 1724 216S1740 276 1770 276S1816 254 1816 216Z" />
          <path d="M2122 235H1976Q1981 280 2023 280Q2051 280 2064 256H2125Q2108 336 2019 336C1952 336 1911 290 1911 215C1911 140 1951 93 2019 93C2088 93 2122 139 2122 215ZM1977 190H2063Q2057 149 2020 149Q1984 149 1977 190Z" />
        </g>
      </svg>
    </span>
  )
}

export function BrandPanel() {
  return (
    <aside className="brand-panel" aria-label="blindside">
      <div className="brand-lockup">
        <Brand />
        <div className="brand-line">
          <span aria-hidden="true">$</span>
          <span>they never see you coming</span>
        </div>
      </div>
      <div className="brand-orbs" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
        <i />
        <i />
        <i />
      </div>
    </aside>
  )
}

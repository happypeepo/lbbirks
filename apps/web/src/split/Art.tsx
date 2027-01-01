import type { Look } from '../../../../packages/shared/avatar.ts'
const paths = {
  help: "M8 9a4 4 0 1 1 6 3.5c-1.5.9-2 1.3-2 3M12 19v.1",
  speaker:"M3 9h4l5-5v16l-5-5H3z M16 9q3 3 0 6 M19 5q7 7 0 14",
  mute:"M3 9h4l5-5v16l-5-5H3z M16 9l6 6m0-6-6 6",
  expand:"M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5",
  close:"M5 5l14 14M19 5 5 19",
  pencil:"M4 15 16 3q1-1 2 0l3 3q1 1 0 2L9 20l-6 1z M13 6l5 5M4 15l5 5",
  fill:"M10 3 3.6 11.4q-1 1.3.3 2.3l7 5.4q1.3 1 2.3-.3L19 11zM4 12.5h13.8M21.5 15.5q2 3.5 0 4.5-2-1 0-4.5z",
  eraser:"M13.5 4.5q1.5-1.5 3 0l4 4q1.5 1.5 0 3L12 20H8l-4.5-4.5q-1.5-1.5 0-3zM8.5 9.5l7 7M12 20h9",
  undo:"M8 4 3 9l5 5M3 9h11q7 0 7 6 0 5-6 5h-3",
  redo:"M16 4l5 5-5 5M21 9H10q-7 0-7 6 0 5 6 5h3",
  trash:"M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10.5v6m4-6v6",
  people:"M9 12a4 4 0 1 1 0-8 4 4 0 0 1 0 8 M2 20q0-6 7-6t7 6zM16 5a3.5 3.5 0 0 1 0 7m2 3q4 0 4 5h-3",
  join:"M12 3h7q2 0 2 2v14q0 2-2 2h-7M2 12h13m-5-5 5 5-5 5",
  dice:"M6 3h12q3 0 3 3v12q0 3-3 3H6q-3 0-3-3V6q0-3 3-3ZM8 8h.1m7.9 0h.1M12 12h.1M8 16h.1m7.9 0h.1",
  play:"M5 4q0-2 2-1l14 8q1.5 1 0 2L7 21q-2 1-2-1Z",
  left:"M18 4 6 12l12 8Z",right:"M6 4l12 8-12 8Z",
}
export function Icon({name}:{name:keyof typeof paths}) {
  return <svg width="24" height="24" viewBox="0 0 24 24" fill={['left','right','play'].includes(name)?'currentColor':'none'} aria-hidden="true">
    <path d={paths[name]} stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"/>
  </svg>
}
export function Logo() {
  const colors=['#ff5a60','#ff9b31','#ffe153','#8de959','#4fe2ed','#b595ff','#ff78bd','#fff','#fff','#fff']
  return <div className="brand" aria-label="Lbbirks.io">
    <div className="lettering" aria-hidden="true">{Array.from('Lbbirks.io',(c,i)=>
      <span key={i} style={{color:colors[i],transform:'rotate('+[-9,3,-5,8,-5,6,-7,0,5,-6][i]+'deg) translateY('+[5,0,-4,-8,-8,-3,0,4,6,7][i]+'%)'}}>{c}</span>)}</div>
    <div className="slogan">You draw. AI guesses!</div>
  </div>
}

export type { Look }
export const palette=['#ffda39','#fd8ba5','#63dfa8','#be9bff','#ff9456','#7fdef7']
export function Critter({look:[hat,face,color]}:{look:Look}) {
  return <svg className="critter" viewBox="0 0 180 160" fill="none" stroke="#19213a" strokeWidth="4.3" strokeLinejoin="round" strokeLinecap="round" aria-label="Player avatar" role="img">
    <ellipse cx="90" cy="149" rx="55" ry="6" fill="#19213a" opacity=".16" stroke="none"/>
    <g fill={palette[color]}>
      <path d="M49 115C21 132 25 99 12 104Q-2 115 18 132Q39 150 54 134M130 115Q144 117 151 96C147 81 153 82 157 90C165 67 170 79 164 92C182 80 178 98 163 103Q154 134 124 136Z"/>
      <path d="M37 125C28 95 38 47 72 39C121 25 145 66 144 114C144 142 122 143 112 143Q91 148 71 143C41 144 33 136 37 125Z"/>
      <path d="M46 116C60 142 126 137 141 114Q143 147 86 144Q44 144 46 116" fill="#9b321b" opacity=".18" stroke="none"/>
      <path d="M61 139q-14 14 5 13t13-12M104 140q-6 14 14 12t3-14"/>
    </g>
    <g fill="#fff">
      <ellipse cx="70" cy="80" rx="16" ry="21" transform="rotate(-8 70 80)"/>
      <ellipse cx="107" cy="78" rx="17" ry="22" transform="rotate(10 107 78)"/>
    </g>
    <g fill="#19213a" stroke="none">
      <ellipse cx={face===2?63:77} cy="82" rx="6" ry="9"/>
      <ellipse cx={face===2?114:101} cy={face===1?70:81} rx="6" ry="9"/>
    </g>
    <path d="M48 102l10-2m63 0 10 3" stroke="#fb787d" strokeWidth="6"/>
    {face===0?<><path d="M73 109Q91 115 110 105Q106 134 89 133Q77 133 73 109Z" fill="#502439"/><path d="M82 123Q96 117 104 123Q103 139 91 139Q84 138 82 123Z" fill="#ff7286" strokeWidth="3"/></>:face===1?<ellipse cx="90" cy="119" rx="11" ry="14" fill="#48263e"/>:<path d="M72 113q8 13 18 1q8 11 19-1"/>}
    <g transform="rotate(-12 85 42)">
      {hat===0?<><path d="M83 27V12" /><path d="M83 13Q34 21 53 6Q61 1 83 13Q117-2 117 9T83 13Z" fill="#62e5b5" strokeWidth="3.5"/>
      <path d="M48 46Q54 17 87 20Q116 21 119 48Z" fill="#fa514c"/>
      <path d="M75 42Q75 20 87 20Q103 24 104 44" fill="#52befb"/>
      <path d="M43 44Q91 37 127 48Q132 57 117 55Q76 49 43 52Z" fill="#ff674f"/></>:hat===1?<path d="M51 46 45 13l25 14L84 5l12 23 27-15-8 33Z" fill="#ff943b"/>:hat===2?<><path d="M43 47Q24 24 84 22T118 49Z" fill="#ff535b"/><path d="M79 22 73 13"/></>:<path d="M72 42Q50 17 69 30L86 41Q90 13 95 31L99 42" fill={palette[color]}/>}
    </g>
  </svg>
}

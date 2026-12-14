// Made by scripts/demo-photos.mjs: don't edit. The browser demo's sample
// photos in demo-public/photos, free photos from Pexels (README → Photo credits).

export interface DemoPhoto {
  /** demo-public/photos/<name>-400.webp and -1600.webp */
  name: string
  function: string
  /** The photo's id on pexels.com. */
  pexels: number
  by: string
  /** This frame's size, as if it were the original. */
  width: number
  height: number
  bytes400: number
  bytes1600: number
}

export const DEMO_PHOTOS: DemoPhoto[] = [
  {
    "name": "haldi-01",
    "function": "Haldi",
    "pexels": 27960941,
    "by": "Kewal Nagda",
    "width": 1200,
    "height": 1500,
    "bytes400": 26628,
    "bytes1600": 365274
  },
  {
    "name": "haldi-02",
    "function": "Haldi",
    "pexels": 35457633,
    "by": "Aalap Creation",
    "width": 1200,
    "height": 800,
    "bytes400": 19624,
    "bytes1600": 111750
  },
  {
    "name": "haldi-03",
    "function": "Haldi",
    "pexels": 7153785,
    "by": "Keyur Mali",
    "width": 1200,
    "height": 1800,
    "bytes400": 19314,
    "bytes1600": 151450
  },
  {
    "name": "haldi-04",
    "function": "Haldi",
    "pexels": 27960941,
    "by": "Kewal Nagda",
    "width": 960,
    "height": 1200,
    "bytes400": 28686,
    "bytes1600": 278100
  },
  {
    "name": "haldi-05",
    "function": "Haldi",
    "pexels": 35457633,
    "by": "Aalap Creation",
    "width": 900,
    "height": 600,
    "bytes400": 18678,
    "bytes1600": 72418
  },
  {
    "name": "haldi-06",
    "function": "Haldi",
    "pexels": 7153785,
    "by": "Keyur Mali",
    "width": 960,
    "height": 1440,
    "bytes400": 19850,
    "bytes1600": 147650
  },
  {
    "name": "haldi-07",
    "function": "Haldi",
    "pexels": 27960941,
    "by": "Kewal Nagda",
    "width": 1200,
    "height": 800,
    "bytes400": 24492,
    "bytes1600": 225948
  },
  {
    "name": "haldi-08",
    "function": "Haldi",
    "pexels": 35457633,
    "by": "Aalap Creation",
    "width": 533,
    "height": 800,
    "bytes400": 18906,
    "bytes1600": 64088
  },
  {
    "name": "haldi-09",
    "function": "Haldi",
    "pexels": 7153785,
    "by": "Keyur Mali",
    "width": 1200,
    "height": 800,
    "bytes400": 17762,
    "bytes1600": 95344
  },
  {
    "name": "mehendi-01",
    "function": "Mehendi",
    "pexels": 8242700,
    "by": "Krishna Videotech",
    "width": 1200,
    "height": 1800,
    "bytes400": 11702,
    "bytes1600": 84874
  },
  {
    "name": "mehendi-02",
    "function": "Mehendi",
    "pexels": 25489380,
    "by": "Rahul Pandit",
    "width": 1200,
    "height": 2268,
    "bytes400": 9938,
    "bytes1600": 114490
  },
  {
    "name": "mehendi-03",
    "function": "Mehendi",
    "pexels": 10454182,
    "by": "Subhasish Baidya",
    "width": 1200,
    "height": 1800,
    "bytes400": 22360,
    "bytes1600": 159142
  },
  {
    "name": "mehendi-04",
    "function": "Mehendi",
    "pexels": 8242700,
    "by": "Krishna Videotech",
    "width": 960,
    "height": 1440,
    "bytes400": 10594,
    "bytes1600": 72744
  },
  {
    "name": "mehendi-05",
    "function": "Mehendi",
    "pexels": 25489380,
    "by": "Rahul Pandit",
    "width": 960,
    "height": 1814,
    "bytes400": 11622,
    "bytes1600": 128560
  },
  {
    "name": "mehendi-06",
    "function": "Mehendi",
    "pexels": 10454182,
    "by": "Subhasish Baidya",
    "width": 960,
    "height": 1440,
    "bytes400": 21096,
    "bytes1600": 130748
  },
  {
    "name": "mehendi-07",
    "function": "Mehendi",
    "pexels": 8242700,
    "by": "Krishna Videotech",
    "width": 1200,
    "height": 800,
    "bytes400": 10356,
    "bytes1600": 56974
  },
  {
    "name": "mehendi-08",
    "function": "Mehendi",
    "pexels": 25489380,
    "by": "Rahul Pandit",
    "width": 1200,
    "height": 800,
    "bytes400": 8900,
    "bytes1600": 64872
  },
  {
    "name": "mehendi-09",
    "function": "Mehendi",
    "pexels": 10454182,
    "by": "Subhasish Baidya",
    "width": 1200,
    "height": 800,
    "bytes400": 15304,
    "bytes1600": 75516
  },
  {
    "name": "wedding-01",
    "function": "Wedding",
    "pexels": 4128977,
    "by": "Rani Sahu",
    "width": 1200,
    "height": 800,
    "bytes400": 17086,
    "bytes1600": 100558
  },
  {
    "name": "wedding-02",
    "function": "Wedding",
    "pexels": 33417236,
    "by": "The Visionary Vows",
    "width": 1200,
    "height": 1800,
    "bytes400": 16122,
    "bytes1600": 171020
  },
  {
    "name": "wedding-03",
    "function": "Wedding",
    "pexels": 38922738,
    "by": "STAR FILM PRODUCTION",
    "width": 1200,
    "height": 1800,
    "bytes400": 16154,
    "bytes1600": 122218
  },
  {
    "name": "wedding-04",
    "function": "Wedding",
    "pexels": 4128977,
    "by": "Rani Sahu",
    "width": 900,
    "height": 600,
    "bytes400": 15806,
    "bytes1600": 65978
  },
  {
    "name": "wedding-05",
    "function": "Wedding",
    "pexels": 33417236,
    "by": "The Visionary Vows",
    "width": 960,
    "height": 1440,
    "bytes400": 17184,
    "bytes1600": 182432
  },
  {
    "name": "wedding-06",
    "function": "Wedding",
    "pexels": 38922738,
    "by": "STAR FILM PRODUCTION",
    "width": 960,
    "height": 1440,
    "bytes400": 15892,
    "bytes1600": 113640
  },
  {
    "name": "wedding-07",
    "function": "Wedding",
    "pexels": 4128977,
    "by": "Rani Sahu",
    "width": 533,
    "height": 800,
    "bytes400": 14298,
    "bytes1600": 49442
  },
  {
    "name": "wedding-08",
    "function": "Wedding",
    "pexels": 33417236,
    "by": "The Visionary Vows",
    "width": 1200,
    "height": 800,
    "bytes400": 16294,
    "bytes1600": 129712
  },
  {
    "name": "wedding-09",
    "function": "Wedding",
    "pexels": 38922738,
    "by": "STAR FILM PRODUCTION",
    "width": 1200,
    "height": 800,
    "bytes400": 15104,
    "bytes1600": 89600
  },
  {
    "name": "reception-01",
    "function": "Reception",
    "pexels": 19613670,
    "by": "Supriyo Raii",
    "width": 1200,
    "height": 800,
    "bytes400": 20532,
    "bytes1600": 129122
  },
  {
    "name": "reception-02",
    "function": "Reception",
    "pexels": 35069916,
    "by": "Ankush Chaure",
    "width": 1200,
    "height": 1804,
    "bytes400": 30470,
    "bytes1600": 368786
  },
  {
    "name": "reception-03",
    "function": "Reception",
    "pexels": 19613670,
    "by": "Supriyo Raii",
    "width": 900,
    "height": 600,
    "bytes400": 18808,
    "bytes1600": 82848
  },
  {
    "name": "reception-04",
    "function": "Reception",
    "pexels": 35069916,
    "by": "Ankush Chaure",
    "width": 960,
    "height": 1443,
    "bytes400": 29674,
    "bytes1600": 357770
  },
  {
    "name": "reception-05",
    "function": "Reception",
    "pexels": 19613670,
    "by": "Supriyo Raii",
    "width": 533,
    "height": 800,
    "bytes400": 22630,
    "bytes1600": 88034
  },
  {
    "name": "reception-06",
    "function": "Reception",
    "pexels": 35069916,
    "by": "Ankush Chaure",
    "width": 1200,
    "height": 800,
    "bytes400": 31966,
    "bytes1600": 250644
  }
]

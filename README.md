# Weather Dashboard - Aminuddin Tamboli

Live weather dashboard built with HTML, CSS and JavaScript (no libraries, no API key).
Data comes from the free Open-Meteo REST APIs (https://open-meteo.com/).

## Features
- Search by city name (Geocoding API -> latitude/longitude -> Forecast API)
- Fetch API with async/await, request timeout and cancellation of outdated requests
- Error handling: empty input, city not found, offline, timeout, network failure, HTTP 4xx/5xx, bad JSON
- Parses nested JSON (current, hourly and daily objects) and builds the page with the DOM
- Shows temperature, feels-like, humidity, wind speed and direction, pressure, precipitation, sunrise/sunset
- Next 12 hours and 5-day forecast
- Celsius/Fahrenheit toggle (re-fetches data in the chosen unit)
- Recent searches, last city and unit remembered with localStorage
- Auto-refresh every 10 minutes, "Use my location" button
- Accessible (labels, live regions, keyboard support) and responsive, with light/dark mode

## Run
Open `index.html` in a browser (internet connection needed for live data).

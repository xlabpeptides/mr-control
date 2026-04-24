# Project Blueprint

## Overview

This application serves as a multi-functional internal tool for Mr. Pizza, providing role-based access to modules for delivery tracking, accounting, and quality control. The application is built with Next.js, Firebase for authentication and database, and Tailwind CSS for styling, featuring a modern "Liquid Glass Apple Design".

## Current Features & Design

*   **Authentication:** Users can register and log in using Firebase Auth.
*   **Delivery Tracking ("Доставки"):**
    *   Functionality to upload and parse `.dat` files for delivery reports.
    *   Calculates and displays detailed delivery data, including driver information, delivery times, and payment details.
    *   Features a modal (`OrderDetailModal`) to show detailed order mathematics based on the Syrve system.
    *   The primary interface is located on the main page.
*   **Admin Panel:** An `/admin` page for user management (viewing users, changing roles, statuses, and departments).
*   **Design Language:**
    *   **Glassmorphism:** Key UI containers use a blurred background effect (`bg-white/20 backdrop-blur-xl`).
    *   **Borders & Shadows:** Elements are defined by subtle borders and deep shadows (`border-white/50 shadow-2xl`).
    *   **Typography:** A clean, sans-serif font similar to SF Pro is used for clarity.
    *   **Iconography:** `lucide-react` is used for icons.

## Plan for Current Request

**Task:** Implement a role-based navigation system and the "Controlling" module skeleton.

**Steps:**

1.  **Create `ControllingModule.tsx`:**
    *   Build a new component for the "Контролинг" (Controlling) module.
    *   This component will have a glassmorphic container.
    *   It will feature two internal tabs: "Нова Проверка" (New Audit) and "Анализ и История" (Analysis & History).
    *   Skeletons for both tabs will be created with placeholder elements for store selection, date, auditor name, deviations, and a live score.

2.  **Restructure `page.tsx` for Role-Based Modules:**
    *   Convert the existing delivery tracking functionality on the main page into its own component, `DeliveriesModule.tsx`.
    *   The main `page.tsx` will become a dashboard that fetches the logged-in user's role from Firestore.
    *   A new sidebar navigation will be implemented.
    *   The navigation links will be dynamically rendered based on the user's role ('Администратор', 'Доставки', 'Счетоводство', 'Контролинг').
    *   The main page will use a state variable (`activeModule`) to display the corresponding module (`DeliveriesModule`, `ControllingModule`, etc.) in the content area.
    *   The default `activeModule` will be the first available module for the user's role.

3.  **Preserve Critical Functionality:**
    *   Ensure that the file parsing, delivery tracking logic, and Syrve math in the `DeliveriesModule` (formerly `page.tsx`) and `OrderDetailModal` remain 100% intact and functional.

